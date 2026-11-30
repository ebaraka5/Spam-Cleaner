import { ImapFlow } from 'imapflow';
import { aggregateMessages, type RawMessage } from '../src/shared/aggregate.ts';
import { isAllowedImapHost, IMAP_PORT, DEFAULT_IMAP_HOST } from '../src/shared/imapHosts.ts';

/**
 * Yahoo / IMAP scanning and deleting, shared by the Node server (server.ts) and the
 * Netlify Functions (netlify/functions). Each call returns an HTTP status and a JSON body.
 */
export interface ImapResult {
  status: number;
  body: Record<string, unknown>;
}

export interface ImapOptions {
  /** Most messages to scan per request. */
  batchSize?: number;
  /**
   * Stop starting new work after this many ms. Serverless functions have a hard time limit
   * (about 10s on Netlify), so a scan returns what it has and the next batch carries on
   * from exactly there; nothing is skipped.
   */
  timeBudgetMs?: number;
}

const FETCH_CHUNK = 100;
const DELETE_GROUP = 500;

/**
 * Test-only: the end-to-end tests run a fake IMAP server on localhost. Honoured ONLY when
 * NODE_ENV is exactly "test" (production hosts set NODE_ENV=production; Netlify Functions
 * never set "test"), so it can't point a real deployment at arbitrary hosts.
 */
const TEST_IMAP_SERVER =
  process.env.NODE_ENV === 'test' && process.env.EMAIL_CLEANER_TEST_IMAP_SERVER
    ? process.env.EMAIL_CLEANER_TEST_IMAP_SERVER
    : null;

function imapClient(body: Record<string, unknown>): ImapFlow | string {
  const { user, pass } = body;
  const host = typeof body.host === 'string' && body.host.trim() ? body.host.trim().toLowerCase() : DEFAULT_IMAP_HOST;
  if (typeof user !== 'string' || typeof pass !== 'string' || !user || !pass) {
    return 'Missing email address or App Password';
  }
  if (!isAllowedImapHost(host)) {
    return `IMAP host "${host}" is not supported`;
  }
  if (body.port !== undefined && Number(body.port) !== IMAP_PORT) {
    return `Only secure IMAP on port ${IMAP_PORT} is supported`;
  }
  if (TEST_IMAP_SERVER) {
    const [testHost, testPort] = TEST_IMAP_SERVER.split(':');
    return new ImapFlow({ host: testHost, port: Number(testPort), secure: false, auth: { user, pass }, logger: false });
  }
  return new ImapFlow({
    host,
    port: IMAP_PORT,
    secure: true,
    auth: { user, pass },
    logger: false,
    socketTimeout: 60_000,
  });
}

/** Compresses UIDs into an IMAP sequence set ("1:5,9,12:14") to keep commands short. */
export function toSequenceSet(uids: number[]): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    parts.push(start === sorted[i] ? String(start) : `${start}:${sorted[i]}`);
  }
  return parts.join(',');
}

async function searchUids(client: ImapFlow, query: Parameters<ImapFlow['search']>[0]): Promise<number[]> {
  const result = await client.search(query, { uid: true });
  return Array.isArray(result) ? result : [];
}

function imapError(err: unknown, fallback: string): ImapResult {
  const e = err as { message?: string; authenticationFailed?: boolean; responseText?: string };
  const text = `${e?.message || ''} ${e?.responseText || ''}`;
  const authFailed = e?.authenticationFailed || /authenticat|invalid credentials|login failed/i.test(text);
  if (!authFailed) console.error(fallback, e?.message);
  return {
    status: authFailed ? 401 : 500,
    body: {
      error: authFailed
        ? 'Sign-in failed. Check your email address and App Password (a normal account password will not work).'
        : e?.message || fallback,
    },
  };
}

const validIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.length <= 20_000 && ids.every((id) => typeof id === 'string' && id.length < 512);

export async function imapScan(body: Record<string, unknown>, options: ImapOptions = {}): Promise<ImapResult> {
  const started = Date.now();
  const batchSize = options.batchSize ?? 500;
  const outOfTime = () => options.timeBudgetMs !== undefined && Date.now() - started > options.timeBudgetMs;

  const client = imapClient(body);
  if (typeof client === 'string') return { status: 400, body: { error: client } };

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      // Page by UID, newest first. UIDs don't shift when messages are deleted between
      // batches, so nothing gets skipped or scanned twice.
      const cursor = Number(body.cursor);
      const allUids = await searchUids(client, { all: true });
      const remaining = Number.isFinite(cursor) && cursor > 0 ? allUids.filter((u) => u < cursor) : allUids;
      const batch = remaining.slice(-batchSize);
      if (batch.length === 0) {
        return { status: 200, body: { domains: {}, nextCursor: null, totalScanned: 0, recentPreviews: [] } };
      }

      // Fetch newest-first in chunks; if time runs short, stop after a whole chunk so the
      // cursor marks exactly what was scanned.
      const messages: RawMessage[] = [];
      let lowestScanned = Infinity;
      for (let end = batch.length; end > 0; end -= FETCH_CHUNK) {
        const chunk = batch.slice(Math.max(0, end - FETCH_CHUNK), end);
        for await (const message of client.fetch(toSequenceSet(chunk), { envelope: true, uid: true, size: true }, { uid: true })) {
          const from = message.envelope?.from?.[0];
          const address = from?.address || '';
          const date = message.envelope?.date;
          messages.push({
            id: String(message.uid),
            from: from?.name ? `${from.name} <${address}>` : address,
            subject: message.envelope?.subject,
            date: date instanceof Date ? date.toISOString() : typeof date === 'string' ? date : undefined,
            sizeBytes: message.size,
          });
        }
        lowestScanned = chunk[0];
        if (outOfTime()) break;
      }
      messages.sort((a, b) => Number(b.id) - Number(a.id));

      const moreLeft = remaining.some((u) => u < lowestScanned);
      const { domains, recentPreviews } = aggregateMessages(messages);
      return {
        status: 200,
        body: { domains, nextCursor: moreLeft ? String(lowestScanned) : null, totalScanned: messages.length, recentPreviews },
      };
    } finally {
      lock.release();
    }
  } catch (err) {
    return imapError(err, 'Failed to connect or scan via IMAP');
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function imapDelete(body: Record<string, unknown>, options: ImapOptions = {}): Promise<ImapResult> {
  const started = Date.now();
  const outOfTime = () => options.timeBudgetMs !== undefined && Date.now() - started > options.timeBudgetMs;

  if (!validIds(body.messageIds)) return { status: 400, body: { error: 'No valid message UIDs provided' } };
  const uids = (body.messageIds as string[]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (uids.length === 0) return { status: 400, body: { error: 'No valid message UIDs provided' } };
  const permanent = body.permanent === true;

  const client = imapClient(body);
  if (typeof client === 'string') return { status: 400, body: { error: client } };

  try {
    await client.connect();

    // Find the real Trash folder (it's not always called "Trash").
    let trashPath = 'Trash';
    if (!permanent) {
      const folders = await client.list();
      trashPath = folders.find((f) => f.specialUse === '\\Trash')?.path || trashPath;
    }

    const lock = await client.getMailboxLock('INBOX');
    try {
      // Work in groups so the IMAP commands stay short (servers cap command length).
      let count = 0;
      const failedIds: string[] = [];
      let groupError: string | undefined;
      for (let i = 0; i < uids.length; i += DELETE_GROUP) {
        if (i > 0 && outOfTime()) {
          groupError = 'Ran out of time before finishing; please run the purge again for the rest.';
          failedIds.push(...uids.slice(i).map(String));
          break;
        }
        const group = uids.slice(i, i + DELETE_GROUP);
        try {
          // Only count messages that actually exist; ones already gone are treated as done.
          const existing = await searchUids(client, { uid: toSequenceSet(group) });
          if (existing.length === 0) continue;
          const range = toSequenceSet(existing);

          if (permanent) {
            // Flags \Deleted and expunges, so the messages are really removed.
            const ok = await client.messageDelete(range, { uid: true });
            if (!ok) throw new Error('The mail server refused to delete the messages');
          } else {
            const moved = await client.messageMove(range, trashPath, { uid: true });
            if (!moved) throw new Error(`Could not move messages to "${trashPath}"`);
          }

          // Verify: anything still in the inbox failed.
          const left = new Set(await searchUids(client, { uid: range }));
          for (const uid of existing) {
            if (left.has(uid)) failedIds.push(String(uid));
            else count++;
          }
        } catch (err) {
          if (count === 0 && failedIds.length === 0) throw err;
          // Earlier groups already succeeded: report them, and everything from here as failed.
          groupError = err instanceof Error ? err.message : 'Delete failed';
          failedIds.push(...uids.slice(i).map(String));
          break;
        }
      }

      return {
        status: 200,
        body: {
          success: failedIds.length === 0,
          count,
          failedIds: failedIds.length ? failedIds : undefined,
          error: failedIds.length ? groupError || 'Some messages could not be removed' : undefined,
        },
      };
    } finally {
      lock.release();
    }
  } catch (err) {
    return imapError(err, 'Failed to delete messages via IMAP');
  } finally {
    await client.logout().catch(() => client.close());
  }
}
