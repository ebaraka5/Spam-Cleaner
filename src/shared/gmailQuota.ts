import { sleep } from './aggregate.ts';

/**
 * Gmail allows each user 15,000 quota units per minute. Reading one message's headers
 * (messages.get) costs 5 units, so a fast scan can hit the limit within seconds. This
 * token bucket keeps us comfortably under it: 11,000 units/minute on average, with a
 * burst of at most 2,500, so any 60-second window stays below 13,500.
 *
 * Unit costs (Google's published table): messages.list 5, messages.get 5,
 * batchModify 50, batchDelete 50, getProfile 1.
 */
export const GMAIL_UNIT_COST = { list: 5, get: 5, batchModify: 50, batchDelete: 50, profile: 1 } as const;

const UNITS_PER_MINUTE = 11_000;
const BURST = 2_500;
const RATE_PER_MS = UNITS_PER_MINUTE / 60_000;

class TokenBucket {
  private tokens = BURST;
  private last = Date.now();
  private queue: Promise<void> = Promise.resolve();
  lastUsed = Date.now();

  /** Waits until `units` are available, first come first served. */
  take(units: number): Promise<void> {
    this.lastUsed = Date.now();
    const turn = this.queue.then(async () => {
      for (;;) {
        const now = Date.now();
        this.tokens = Math.min(BURST, this.tokens + (now - this.last) * RATE_PER_MS);
        this.last = now;
        if (this.tokens >= units) {
          this.tokens -= units;
          return;
        }
        await sleep(Math.ceil((units - this.tokens) / RATE_PER_MS));
      }
    });
    this.queue = turn.catch(() => {});
    return turn;
  }

  /** Google said we're over the limit anyway (e.g. another tab is scanning): back off. */
  drain() {
    this.tokens = 0;
    this.last = Date.now();
  }
}

// One bucket per access token (per signed-in user). The server proxy may serve several users.
const buckets = new Map<string, TokenBucket>();

export function gmailQuota(token: string): TokenBucket {
  let bucket = buckets.get(token);
  if (!bucket) {
    if (buckets.size > 500) {
      const cutoff = Date.now() - 10 * 60_000;
      for (const [key, b] of buckets) if (b.lastUsed < cutoff) buckets.delete(key);
    }
    bucket = new TokenBucket();
    buckets.set(token, bucket);
  }
  return bucket;
}

/**
 * True for Gmail's "slow down" answers. Google sends these as 429, or as 403 with reason
 * rateLimitExceeded / userRateLimitExceeded / quotaExceeded ("Quota exceeded for quota
 * metric 'Total Query Cost'...").
 */
export async function isGmailRateLimited(res: Response): Promise<boolean> {
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  const body = await res.clone().json().catch(() => null);
  const reasons: string[] = (body?.error?.errors || []).map((e: { reason?: string }) => e.reason || '');
  const text = `${reasons.join(' ')} ${body?.error?.message || ''} ${body?.error?.status || ''}`;
  return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|Quota exceeded|RESOURCE_EXHAUSTED/i.test(text);
}

/** Pauses between retries of a rate-limited request. Exported so tests can shorten them. */
export const gmailRetry = { delaysMs: [2_000, 8_000, 20_000, 40_000] };

export const GMAIL_RATE_LIMIT_MESSAGE =
  "Gmail is limiting how fast this app can read your mailbox (Google's per-minute quota). Wait a minute, then press Scan Next to continue where it stopped.";

/**
 * fetch() for Gmail: waits for quota first, then retries Google's "slow down" answers with
 * growing pauses (Google's limit is per minute, so the last wait is long enough for the
 * window to reset).
 */
export async function gmailFetch(token: string, url: string, init: RequestInit, units: number): Promise<Response> {
  const bucket = gmailQuota(token);
  const waits = gmailRetry.delaysMs;
  for (let attempt = 0; ; attempt++) {
    await bucket.take(units);
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (err) {
      if (attempt >= 2) throw err;
      await sleep(1_000 * (attempt + 1));
      continue;
    }
    const limited = await isGmailRateLimited(res);
    const transient = res.status >= 500;
    if ((!limited && !transient) || attempt >= waits.length) return res;
    if (limited) bucket.drain();
    const retryAfter = Number(res.headers.get('retry-after'));
    await sleep(retryAfter > 0 ? Math.min(retryAfter * 1000, 60_000) : waits[attempt]);
    // (Retry-After from Google is honoured, capped at a minute.)
  }
}
