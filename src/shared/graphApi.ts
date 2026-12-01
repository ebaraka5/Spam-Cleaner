import type { BatchScanResult, DeleteResult } from '../types/provider.ts';
import { aggregateMessages, fetchWithRetry, sleep, ApiError, type RawMessage } from './aggregate.ts';

/**
 * Microsoft Graph calls shared by the browser adapter and the server proxy.
 */
const GRAPH = 'https://graph.microsoft.com/v1.0';
// PR_MESSAGE_SIZE: Graph has no size property on messages, so read the MAPI one.
const SIZE_PROP = 'Integer 0x0E08';

/**
 * Cleans up what people typically paste: a "Bearer " prefix, quotes, the whole
 * "Authorization: Bearer ..." header, or line breaks from wrapped text.
 */
export function normalizeGraphToken(raw: string): string {
  return raw
    .trim()
    .replace(/^authorization\s*:\s*/i, '')
    .replace(/^bearer\s+/i, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, '');
}

/**
 * Quick shape check before calling Microsoft. Work/school tokens are JWTs
 * ("eyJ..." with two dots); personal-account tokens are long opaque strings
 * (usually starting "EwA"/"EwB"). Anything short is almost certainly a password.
 */
export function looksLikeGraphToken(token: string): boolean {
  if (token.length < 100) return false;
  if (token.startsWith('eyJ')) return token.split('.').length === 3;
  return /^[A-Za-z0-9\-_.~+/=!*%]+$/.test(token);
}

/** Turns Graph's error responses into something a person can act on. */
export function describeGraphError(status: number, code?: string, message?: string): string {
  const text = `${code || ''} ${message || ''}`;
  if (/not well formed|CompactToken parsing|IDX14100|IDX12741|IDX14102|80049217|malformed/i.test(text)) {
    return "That isn't a valid Microsoft access token. Paste the token from Graph Explorer's \"Access token\" tab (not your Microsoft password), and copy all of it.";
  }
  if (/lifetime validation|expired|80049228|TokenExpired/i.test(text)) {
    return 'This access token has expired (they only last about an hour). Get a fresh one from Graph Explorer and paste it again.';
  }
  if (/invalid audience|audience/i.test(text)) {
    return 'This token is for a different Microsoft service. Copy the token from Graph Explorer\'s "Access token" tab, which is for Microsoft Graph.';
  }
  if (/MailboxNotEnabledForRESTAPI|MailboxNotSupported|ResourceNotFound.*mailbox/i.test(text)) {
    return "This Microsoft account doesn't have an Outlook mailbox that Microsoft Graph can reach (for example an on-premises Exchange mailbox).";
  }
  if (status === 403 || /ErrorAccessDenied|Access is denied|insufficient privileges|Authorization_RequestDenied/i.test(text)) {
    return 'The token is missing mail permission. In Graph Explorer, open "Modify permissions", consent to Mail.ReadWrite, then copy a new token from the "Access token" tab.';
  }
  if (status === 401) {
    return 'Microsoft rejected this token. Get a fresh one from Graph Explorer\'s "Access token" tab and paste it again.';
  }
  return message || `Microsoft Graph request failed (${status})`;
}

async function graphError(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => ({}) as Record<string, any>);
  return new ApiError(describeGraphError(res.status, body?.error?.code, body?.error?.message), res.status);
}

/**
 * Checks a token before connecting: that Microsoft accepts it and that it can read
 * the mailbox. Returns the account's address.
 */
export async function graphVerifyToken(token: string): Promise<{ email: string }> {
  if (!looksLikeGraphToken(token)) {
    throw new ApiError(describeGraphError(401, 'IDX14100'), 401);
  }
  const auth = { headers: { Authorization: `Bearer ${token}` } };

  const me = await fetchWithRetry(`${GRAPH}/me?$select=mail,userPrincipalName`, auth);
  if (!me.ok) throw await graphError(me);
  const profile = await me.json();

  // Reading the inbox proves the token has mail permission, not just sign-in.
  const inbox = await fetchWithRetry(`${GRAPH}/me/mailFolders/inbox?$select=id`, auth);
  if (!inbox.ok) throw await graphError(inbox);

  return { email: profile.mail || profile.userPrincipalName || 'Outlook User' };
}

/** Gmail-style scope strings are shared across providers; anything not limited to the inbox means "all folders". */
export const isAllMailScope = (query?: string) => !!query && !query.includes('in:inbox');

/** Only follow pagination links that point back at Graph (the token must never go anywhere else). */
const isGraphLink = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'graph.microsoft.com';
  } catch {
    return false;
  }
};

async function folderId(token: string, wellKnown: string): Promise<string | null> {
  const res = await fetchWithRetry(`${GRAPH}/me/mailFolders/${wellKnown}?$select=id`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()).id || null;
}

export async function graphScan(token: string, cursor: string | undefined, query?: string): Promise<BatchScanResult> {
  const allMail = isAllMailScope(query);
  let url: string;
  if (cursor) {
    if (!isGraphLink(cursor)) throw new Error('Invalid Microsoft Graph page cursor');
    url = cursor;
  } else {
    const path = allMail ? '/me/messages' : '/me/mailFolders/inbox/messages';
    const params = new URLSearchParams({
      $top: '500',
      $select: 'id,from,subject,receivedDateTime,bodyPreview,parentFolderId,flag',
      $expand: `singleValueExtendedProperties($filter=id eq '${SIZE_PROP}')`,
    });
    url = `${GRAPH}${path}?${params.toString()}`;
  }

  const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw await graphError(res);
  const data = await res.json();
  const value: any[] = data.value || [];

  // "All folders" still shouldn't include mail that's already in Deleted Items or Junk.
  const excluded = new Set<string>();
  if (allMail) {
    for (const id of await Promise.all([folderId(token, 'deleteditems'), folderId(token, 'junkemail')])) {
      if (id) excluded.add(id);
    }
  }

  const messages: RawMessage[] = value
    .filter((m) => !excluded.has(m.parentFolderId))
    .map((m) => {
      const name = m.from?.emailAddress?.name;
      const address = m.from?.emailAddress?.address || '';
      const size = Number(m.singleValueExtendedProperties?.[0]?.value);
      return {
        id: m.id,
        from: name ? `${name} <${address}>` : address,
        subject: m.subject,
        date: m.receivedDateTime,
        sizeBytes: Number.isFinite(size) ? size : undefined,
        starred: m.flag?.flagStatus === 'flagged',
        snippet: m.bodyPreview,
      };
    });

  const { domains, recentPreviews } = aggregateMessages(messages);
  return {
    domains,
    nextCursor: data['@odata.nextLink'] || null,
    totalScanned: messages.length,
    recentPreviews,
  };
}

/** IDs of every currently flagged message, fetched fresh right before a delete. */
async function graphFlaggedIds(token: string): Promise<Set<string>> {
  const flagged = new Set<string>();
  let url: string | null = `${GRAPH}/me/messages?${new URLSearchParams({
    $filter: "flag/flagStatus eq 'flagged'",
    $select: 'id',
    $top: '500',
  }).toString()}`;
  while (url) {
    const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw await graphError(res);
    const data = await res.json();
    for (const m of data.value || []) flagged.add(m.id);
    const next: string | undefined = data['@odata.nextLink'];
    url = next && isGraphLink(next) ? next : null;
  }
  return flagged;
}

export async function graphDelete(token: string, requestedIds: string[], permanent: boolean): Promise<DeleteResult> {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  // Final safety check at the moment of deleting: never touch a flagged message. If the
  // check itself fails, nothing is deleted.
  let flagged: Set<string>;
  try {
    flagged = await graphFlaggedIds(token);
  } catch (err) {
    if ((err as ApiError).status === 401) throw err;
    return {
      success: false,
      count: 0,
      failedIds: requestedIds,
      error: `Couldn't confirm which emails are flagged, so nothing was deleted. ${(err as Error).message}`,
    };
  }
  const keptIds = requestedIds.filter((id) => flagged.has(id));
  const messageIds = keptIds.length ? requestedIds.filter((id) => !flagged.has(id)) : requestedIds;
  const BATCH = 20; // Graph JSON batching limit
  const failedIds: string[] = [];
  let done = 0;
  let lastError: string | undefined;

  for (let i = 0; i < messageIds.length; i += BATCH) {
    let pending = messageIds.slice(i, i + BATCH);

    for (let attempt = 0; attempt < 4 && pending.length > 0; attempt++) {
      const requests = pending.map((id, idx) => ({
        id: String(idx),
        method: 'POST',
        url: permanent
          ? `/me/messages/${encodeURIComponent(id)}/permanentDelete`
          : `/me/messages/${encodeURIComponent(id)}/move`,
        headers: { 'Content-Type': 'application/json' },
        body: permanent ? {} : { destinationId: 'deleteditems' },
      }));

      const res = await fetchWithRetry(`${GRAPH}/$batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ requests }),
      });
      if (!res.ok) {
        const err = await graphError(res);
        if (res.status === 401) throw err;
        lastError = err.message;
        break;
      }

      const body = await res.json();
      const retry: string[] = [];
      let retryAfter = 1;
      for (const r of body.responses || []) {
        const id = pending[Number(r.id)];
        if (id === undefined) continue;
        // 404 means the message is already gone, which is the outcome we wanted.
        if ((r.status >= 200 && r.status < 300) || r.status === 404) {
          done++;
        } else if (r.status === 429 || r.status >= 500) {
          retry.push(id);
          retryAfter = Math.max(retryAfter, Number(r.headers?.['Retry-After']) || 1);
        } else {
          failedIds.push(id);
          lastError = describeGraphError(r.status, r.body?.error?.code, r.body?.error?.message);
        }
      }
      pending = retry;
      if (pending.length > 0) await sleep(Math.min(retryAfter, 30) * 1000);
    }

    failedIds.push(...pending);
  }

  return {
    success: failedIds.length === 0,
    count: done,
    failedIds: failedIds.length ? failedIds : undefined,
    keptIds: keptIds.length ? keptIds : undefined,
    error: failedIds.length ? lastError || 'Some messages could not be deleted' : undefined,
  };
}
