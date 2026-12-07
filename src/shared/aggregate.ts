import type { DomainGroup, MessagePreview } from '../types/provider.ts';
import { extractDomain, categorizeDomain } from '../utils/domainParser.ts';

/** Provider-neutral message metadata used to build domain groups. */
export interface RawMessage {
  id: string;
  from: string;
  subject?: string;
  date?: string;
  /** Message size in bytes, when the provider reports it. */
  sizeBytes?: number;
  snippet?: string;
  /** Starred (Gmail) / flagged (Outlook, IMAP): the user marked it as important, so it's never deletable. */
  starred?: boolean;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const toTime = (value?: string) => {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(t) ? 0 : t;
};

/**
 * Groups messages by sender domain. Sizes are summed across every message in
 * the group (not taken from the first message only).
 */
export function aggregateMessages(
  messages: RawMessage[],
  previewLimit = 10
): { domains: Record<string, DomainGroup>; recentPreviews: MessagePreview[] } {
  const domains: Record<string, DomainGroup> = {};
  const recentPreviews: MessagePreview[] = [];

  for (const msg of messages) {
    const { domain, email, name } = extractDomain(msg.from);
    const subject = msg.subject || '(No Subject)';
    const date = msg.date || '';

    let group = domains[domain];
    if (!group) {
      const cat = categorizeDomain(domain);
      group = domains[domain] = {
        count: 0,
        messageIds: [],
        sampleSubjects: [],
        sampleSenders: [],
        lastDate: date,
        category: cat.category,
        isSafeSender: cat.isSafeSender,
      };
    }

    if (msg.starred) {
      // Kept out of messageIds, so no bulk action can ever include it.
      group.starredKept = (group.starredKept || 0) + 1;
    } else {
      group.count += 1;
      group.messageIds.push(msg.id);
    }

    if (!msg.starred && typeof msg.sizeBytes === 'number' && msg.sizeBytes > 0) {
      group.estimatedSizeKb = (group.estimatedSizeKb || 0) + msg.sizeBytes / 1024;
    }
    if (group.sampleSubjects!.length < 5 && !group.sampleSubjects!.includes(subject)) {
      group.sampleSubjects!.push(subject);
    }
    if (email && group.sampleSenders!.length < 3 && !group.sampleSenders!.includes(email)) {
      group.sampleSenders!.push(email);
    }
    if (toTime(date) > toTime(group.lastDate)) {
      group.lastDate = date;
    }

    if (recentPreviews.length < previewLimit) {
      recentPreviews.push({
        id: msg.id,
        sender: name && name !== email ? `${name} (${email})` : email,
        subject,
        date,
        snippet: msg.snippet || '',
      });
    }
  }

  for (const group of Object.values(domains)) {
    if (group.estimatedSizeKb !== undefined) {
      group.estimatedSizeKb = Math.round(group.estimatedSizeKb);
    }
  }

  return { domains, recentPreviews };
}

/** Runs `worker` over `items` with at most `limit` in flight at once. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * fetch() with retries on rate limiting (429) and transient server errors (5xx),
 * honouring Retry-After when the provider sends it.
 */
export async function fetchWithRetry(url: string, init: RequestInit, attempts = 4): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(url, init);
      if ((res.status === 429 || res.status >= 500) && attempt < attempts - 1) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 500 * 2 ** attempt);
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < attempts - 1) await sleep(500 * 2 ** attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Network request failed');
}

export async function readApiError(res: Response, fallback: string): Promise<ApiError> {
  const body = await res.json().catch(() => ({}) as Record<string, any>);
  const message = body?.error?.message || body?.error || fallback;
  return new ApiError(typeof message === 'string' ? message : fallback, res.status);
}
