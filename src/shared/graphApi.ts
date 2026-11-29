import type { BatchScanResult, DeleteResult } from '../types/provider.ts';
import { aggregateMessages, fetchWithRetry, readApiError, sleep, type RawMessage } from './aggregate.ts';

/**
 * Microsoft Graph calls shared by the browser adapter and the server proxy.
 */
const GRAPH = 'https://graph.microsoft.com/v1.0';
// PR_MESSAGE_SIZE: Graph has no size property on messages, so read the MAPI one.
const SIZE_PROP = 'Integer 0x0E08';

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
      $select: 'id,from,subject,receivedDateTime,bodyPreview,parentFolderId',
      $expand: `singleValueExtendedProperties($filter=id eq '${SIZE_PROP}')`,
    });
    url = `${GRAPH}${path}?${params.toString()}`;
  }

  const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw await readApiError(res, `Microsoft Graph request failed (${res.status})`);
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

export async function graphDelete(token: string, messageIds: string[], permanent: boolean): Promise<DeleteResult> {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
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
        const err = await readApiError(res, `Microsoft batch request failed (${res.status})`);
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
          lastError = r.body?.error?.message || `Request failed (${r.status})`;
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
    error: failedIds.length ? lastError || 'Some messages could not be deleted' : undefined,
  };
}
