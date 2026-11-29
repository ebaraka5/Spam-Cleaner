import type { BatchScanResult, DeleteResult } from '../types/provider.ts';
import { aggregateMessages, fetchWithRetry, mapWithConcurrency, readApiError, ApiError, type RawMessage } from './aggregate.ts';

/**
 * Gmail REST calls shared by the browser adapter and the server proxy.
 * Uses plain fetch so it runs unchanged in both places.
 */
const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const BATCH_LIMIT = 500;
// messages.get costs 5 quota units; Gmail allows 250 units/user/second.
// 10 in flight stays comfortably under that, and 429s are retried with backoff.
const METADATA_CONCURRENCY = 10;

export const GMAIL_FULL_ACCESS_SCOPE = 'https://mail.google.com/';

export async function gmailScan(token: string, cursor: string | undefined, query: string): Promise<BatchScanResult> {
  const auth = { Authorization: `Bearer ${token}` };

  const listUrl = new URL(`${BASE}/messages`);
  listUrl.searchParams.set('maxResults', String(BATCH_LIMIT));
  listUrl.searchParams.set('q', query || 'in:inbox');
  if (cursor) listUrl.searchParams.set('pageToken', cursor);

  const listRes = await fetchWithRetry(listUrl.toString(), { headers: auth });
  if (!listRes.ok) throw await readApiError(listRes, `Gmail message list failed (${listRes.status})`);

  const listData = await listRes.json();
  const ids: string[] = (listData.messages || []).map((m: { id: string }) => m.id);
  const nextCursor: string | null = listData.nextPageToken || null;

  if (ids.length === 0) {
    return { domains: {}, nextCursor: null, totalScanned: 0, recentPreviews: [] };
  }

  let authError: ApiError | null = null;
  const details = await mapWithConcurrency(ids, METADATA_CONCURRENCY, async (id): Promise<RawMessage | null> => {
    if (authError) return null;
    const url = new URL(`${BASE}/messages/${encodeURIComponent(id)}`);
    url.searchParams.set('format', 'metadata');
    for (const h of ['From', 'Subject', 'Date']) url.searchParams.append('metadataHeaders', h);
    try {
      const res = await fetchWithRetry(url.toString(), { headers: auth });
      if (res.status === 401) {
        authError = await readApiError(res, 'Gmail session expired. Please sign in again.');
        return null;
      }
      if (!res.ok) return null;
      const item = await res.json();
      const headers: Array<{ name: string; value: string }> = item.payload?.headers || [];
      const header = (name: string) => headers.find((h) => h.name?.toLowerCase() === name)?.value;
      return {
        id: item.id,
        from: header('from') || '',
        subject: header('subject'),
        date: header('date') || (item.internalDate ? new Date(Number(item.internalDate)).toISOString() : undefined),
        sizeBytes: item.sizeEstimate,
        snippet: item.snippet,
      };
    } catch {
      return null;
    }
  });

  if (authError) throw authError;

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

export async function gmailDelete(token: string, messageIds: string[], permanent: boolean): Promise<DeleteResult> {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const CHUNK = 1000; // Gmail's limit for batchDelete / batchModify
  let done = 0;

  for (let i = 0; i < messageIds.length; i += CHUNK) {
    const ids = messageIds.slice(i, i + CHUNK);
    const res = permanent
      ? await fetchWithRetry(`${BASE}/messages/batchDelete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids }),
        })
      : await fetchWithRetry(`${BASE}/messages/batchModify`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids, addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] }),
        });

    if (!res.ok) {
      const err = await readApiError(res, `Gmail ${permanent ? 'delete' : 'trash'} failed (${res.status})`);
      // Expired token: nothing in this chunk was touched; let the app ask the user to reconnect.
      if (res.status === 401 && done === 0) throw err;
      if (permanent && res.status === 403) {
        err.message =
          'Permanent delete needs full Gmail access. Disconnect and sign in with Google again to grant it, or use Move to Trash.';
      }
      // Earlier chunks already succeeded; report them so the UI stays accurate.
      return { success: false, count: done, failedIds: messageIds.slice(i), error: err.message };
    }
    done += ids.length;
  }

  return { success: true, count: done };
}
