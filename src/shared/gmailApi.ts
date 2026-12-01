import type { BatchScanResult, DeleteResult } from '../types/provider.ts';
import { aggregateMessages, mapWithConcurrency, readApiError, ApiError, type RawMessage } from './aggregate.ts';
import { gmailFetch, GMAIL_UNIT_COST, isGmailRateLimited, GMAIL_RATE_LIMIT_MESSAGE } from './gmailQuota.ts';

/**
 * Gmail REST calls shared by the browser adapter and the server proxy.
 * Uses plain fetch so it runs unchanged in both places.
 */
const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const BATCH_LIMIT = 500;
// Requests in flight at once. The real pacing is done by gmailQuota (Google's
// per-user, per-minute quota); this just keeps the browser from opening too many.
const METADATA_CONCURRENCY = 10;

export const GMAIL_FULL_ACCESS_SCOPE = 'https://mail.google.com/';

export async function gmailScan(token: string, cursor: string | undefined, query: string): Promise<BatchScanResult> {
  const auth = { Authorization: `Bearer ${token}` };

  const listUrl = new URL(`${BASE}/messages`);
  listUrl.searchParams.set('maxResults', String(BATCH_LIMIT));
  listUrl.searchParams.set('q', query || 'in:inbox');
  if (cursor) listUrl.searchParams.set('pageToken', cursor);

  const listRes = await gmailFetch(token, listUrl.toString(), { headers: auth }, GMAIL_UNIT_COST.list);
  if (!listRes.ok) {
    if (await isGmailRateLimited(listRes)) throw new ApiError(GMAIL_RATE_LIMIT_MESSAGE, 429);
    throw await readApiError(listRes, `Gmail message list failed (${listRes.status})`);
  }

  const listData = await listRes.json();
  const ids: string[] = (listData.messages || []).map((m: { id: string }) => m.id);
  const nextCursor: string | null = listData.nextPageToken || null;

  if (ids.length === 0) {
    return { domains: {}, nextCursor: null, totalScanned: 0, recentPreviews: [] };
  }

  let authError: ApiError | null = null;
  let rateLimited = false;
  const details = await mapWithConcurrency(ids, METADATA_CONCURRENCY, async (id): Promise<RawMessage | null> => {
    if (authError || rateLimited) return null;
    const url = new URL(`${BASE}/messages/${encodeURIComponent(id)}`);
    url.searchParams.set('format', 'metadata');
    for (const h of ['From', 'Subject', 'Date']) url.searchParams.append('metadataHeaders', h);
    try {
      const res = await gmailFetch(token, url.toString(), { headers: auth }, GMAIL_UNIT_COST.get);
      if (res.status === 401) {
        authError = await readApiError(res, 'Gmail session expired. Please sign in again.');
        return null;
      }
      if (!res.ok) {
        // Still over Google's limit after the retries: give up on this batch (below) rather
        // than skip messages, so the next scan starts from the same place.
        if (await isGmailRateLimited(res)) rateLimited = true;
        return null;
      }
      const item = await res.json();
      const headers: Array<{ name: string; value: string }> = item.payload?.headers || [];
      const header = (name: string) => headers.find((h) => h.name?.toLowerCase() === name)?.value;
      return {
        id: item.id,
        from: header('from') || '',
        subject: header('subject'),
        date: header('date') || (item.internalDate ? new Date(Number(item.internalDate)).toISOString() : undefined),
        sizeBytes: item.sizeEstimate,
        starred: Array.isArray(item.labelIds) && item.labelIds.includes('STARRED'),
        snippet: item.snippet,
      };
    } catch {
      return null;
    }
  });

  if (authError) throw authError;
  if (rateLimited) throw new ApiError(GMAIL_RATE_LIMIT_MESSAGE, 429);

  const messages = details.filter((m): m is RawMessage => m !== null);
  const { domains, recentPreviews } = aggregateMessages(messages);

  return {
    domains,
    nextCursor,
    totalScanned: messages.length,
    skipped: ids.length - messages.length,
    recentPreviews,
  };
}

/**
 * IDs of every currently starred message, fetched fresh right before a delete so a message
 * starred after the scan is still kept. Cheap: 5 quota units per 500 messages.
 */
async function gmailStarredIds(token: string): Promise<Set<string>> {
  const starred = new Set<string>();
  let pageToken: string | undefined;
  do {
    const url = new URL(`${BASE}/messages`);
    url.searchParams.set('q', 'is:starred');
    url.searchParams.set('maxResults', '500');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const res = await gmailFetch(token, url.toString(), { headers: { Authorization: `Bearer ${token}` } }, GMAIL_UNIT_COST.list);
    if (!res.ok) {
      if (await isGmailRateLimited(res)) throw new ApiError("Gmail's per-minute limit was reached.", 429);
      throw await readApiError(res, `Could not check starred messages (${res.status})`);
    }
    const data = await res.json();
    for (const m of data.messages || []) starred.add(m.id);
    pageToken = data.nextPageToken || undefined;
  } while (pageToken);
  return starred;
}

export async function gmailDelete(token: string, requestedIds: string[], permanent: boolean): Promise<DeleteResult> {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const CHUNK = 1000; // Gmail's limit for batchDelete / batchModify
  let done = 0;

  // Final safety check at the moment of deleting: never touch a starred message. If the
  // check itself fails, nothing is deleted.
  let starred: Set<string>;
  try {
    starred = await gmailStarredIds(token);
  } catch (err) {
    if ((err as ApiError).status === 401) throw err;
    return {
      success: false,
      count: 0,
      failedIds: requestedIds,
      error: `Couldn't confirm which emails are starred, so nothing was deleted. ${(err as Error).message} Please try again in a minute.`,
    };
  }
  const keptIds = requestedIds.filter((id) => starred.has(id));
  const messageIds = keptIds.length ? requestedIds.filter((id) => !starred.has(id)) : requestedIds;
  const kept = keptIds.length ? { keptIds } : {};

  for (let i = 0; i < messageIds.length; i += CHUNK) {
    const ids = messageIds.slice(i, i + CHUNK);
    const res = permanent
      ? await gmailFetch(token, `${BASE}/messages/batchDelete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids }),
        }, GMAIL_UNIT_COST.batchDelete)
      : await gmailFetch(token, `${BASE}/messages/batchModify`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids, addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] }),
        }, GMAIL_UNIT_COST.batchModify);

    if (!res.ok) {
      const rateLimited = await isGmailRateLimited(res);
      const err = rateLimited
        ? new ApiError("Gmail's per-minute limit was reached part-way through. Wait a minute and run the purge again for the rest.", 429)
        : await readApiError(res, `Gmail ${permanent ? 'delete' : 'trash'} failed (${res.status})`);
      // Expired token: nothing in this chunk was touched; let the app ask the user to reconnect.
      if (res.status === 401 && done === 0) throw err;
      if (permanent && res.status === 403 && !rateLimited) {
        err.message =
          'Permanent delete needs full Gmail access. Disconnect and sign in with Google again to grant it, or use Move to Trash.';
      }
      // Earlier chunks already succeeded; report them so the UI stays accurate.
      return { success: false, count: done, failedIds: messageIds.slice(i), error: err.message, ...kept };
    }
    done += ids.length;
  }

  return { success: true, count: done, ...kept };
}
