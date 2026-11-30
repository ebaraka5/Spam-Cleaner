import type { DeleteResult } from '../../types/provider.ts';
import { ApiError, sleep } from '../../shared/aggregate.ts';

/** Max message IDs sent to the server in one request (keeps bodies well under the server's limit). */
export const PROXY_DELETE_CHUNK = 1000;

/**
 * POSTs JSON to our own server. Errors keep the HTTP status (so a 401 can trigger a
 * reconnect), and rate-limit responses (429) are retried after the server's Retry-After.
 */
export async function postJson<T>(
  path: string,
  body: unknown,
  options: { token?: string; fallbackError: string; notJsonError?: string }
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error(options.notJsonError || 'Could not reach the Email Cleaner server.');
    }

    if (res.status === 429 && attempt < 3) {
      const wait = Number(res.headers.get('retry-after'));
      await sleep((wait > 0 ? Math.min(wait, 60) : 5) * 1000);
      continue;
    }

    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    if (!isJson) throw new ApiError(options.notJsonError || options.fallbackError, res.status);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.error || options.fallbackError, res.status);
    return data as T;
  }
}

/** Sends a large delete in chunks and merges the results. Stops at the first hard error. */
export async function deleteInChunks(
  messageIds: string[],
  run: (chunk: string[]) => Promise<DeleteResult>,
  chunkSize: number = PROXY_DELETE_CHUNK
): Promise<DeleteResult> {
  let count = 0;
  const failedIds: string[] = [];
  let error: string | undefined;

  for (let i = 0; i < messageIds.length; i += chunkSize) {
    const chunk = messageIds.slice(i, i + chunkSize);
    let result: DeleteResult;
    try {
      result = await run(chunk);
    } catch (err) {
      // Nothing deleted so far can be lost track of: report it, plus everything not attempted.
      if (count === 0 && failedIds.length === 0) throw err;
      return {
        success: false,
        count,
        failedIds: [...failedIds, ...messageIds.slice(i)],
        error: err instanceof Error ? err.message : 'Delete failed',
      };
    }
    count += result.count;
    if (result.failedIds) failedIds.push(...result.failedIds);
    else if (!result.success) failedIds.push(...chunk.slice(result.count));
    if (result.error) error = result.error;
  }

  return {
    success: failedIds.length === 0,
    count,
    failedIds: failedIds.length ? failedIds : undefined,
    error: failedIds.length ? error || 'Some messages could not be deleted' : undefined,
  };
}
