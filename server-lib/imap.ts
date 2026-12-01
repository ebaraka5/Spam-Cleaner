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

/**
 * Message IDs and the scan cursor carry the mailbox's UIDVALIDITY ("<uidvalidity>:<uid>").
 * If the server ever rebuilds the mailbox, UIDVALIDITY changes and old UIDs may point at
 * different messages, so a scan or delete with a stale value is refused (nothing touched).
 */
const MAILBOX_CHANGED: ImapResult = {
  status: 409,
  body: {
    error:
      'Your inbox was reorganised by the mail server since this scan started, so the saved message references may now point at different emails. Nothing was deleted. Press Reset and scan again.',
  },
};
const ID_PATTERN = /^(\d+):(\d+)$/;
const currentValidity = (client: ImapFlow) => (client.mailbox ? String(client.mailbox.uidValidity) : '0');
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
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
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
      const validity = currentValidity(client);
      let cursor = 0;
      if (body.cursor !== undefined && body.cursor !== null && body.cursor !== '') {
        const m = ID_PATTERN.exec(String(body.cursor));
        if (!m) return { status: 400, body: { error: 'Invalid scan position. Press Reset and scan again.' } };
        if (m[1] !== validity) return MAILBOX_CHANGED;
        cursor = Number(m[2]);
      }
      const allUids = await searchUids(client, { all: true });
      const remaining = cursor > 0 ? allUids.filter((u) => u < cursor) : allUids;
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
        for await (const message of client.fetch(toSequenceSet(chunk), { envelope: true, uid: true, size: true, flags: true }, { uid: true })) {
          const from = message.envelope?.from?.[0];
          const address = from?.address || '';
          const date = message.envelope?.date;
          messages.push({
            id: `${validity}:${message.uid}`,
            starred: !!message.flags?.has('\\Flagged'),
            from: from?.name ? `${from.name} <${address}>` : address,
            subject: message.envelope?.subject,
            date: date instanceof Date ? date.toISOString() : typeof date === 'string' ? date : undefined,
            sizeBytes: message.size,
          });
        }
        lowestScanned = chunk[0];
        if (outOfTime()) break;
      }
      const uidOf = (id: string) => Number(id.split(':')[1]);
      messages.sort((a, b) => uidOf(b.id) - uidOf(a.id));

      const moreLeft = remaining.some((u) => u < lowestScanned);
      const { domains, recentPreviews } = aggregateMessages(messages);
      return {
        status: 200,
        body: { domains, nextCursor: moreLeft ? `${validity}:${lowestScanned}` : null, totalScanned: messages.length, recentPreviews },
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

  if (!validIds(body.messageIds)) return { status: 400, body: { error: 'No valid message IDs provided' } };
  const parsed = (body.messageIds as string[]).map((id) => ID_PATTERN.exec(id));
  if (parsed.some((m) => !m)) {
    return { status: 400, body: { error: 'These messages came from an older scan. Press Reset and scan again before deleting.' } };
  }
  const validities = new Set(parsed.map((m) => m![1]));
  if (validities.size !== 1) return MAILBOX_CHANGED;
  const expectedValidity = [...validities][0];
  const uids = parsed.map((m) => Number(m![2])).filter((n) => Number.isInteger(n) && n > 0);
  if (uids.length === 0) return { status: 400, body: { error: 'No valid message IDs provided' } };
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
      const validity = currentValidity(client);
      if (validity !== expectedValidity) return MAILBOX_CHANGED;
      const idOf = (uid: number) => `${validity}:${uid}`;

      // Work in groups so the IMAP commands stay short (servers cap command length).
      let count = 0;
      const failedIds: string[] = [];
      const keptIds: string[] = [];
      let groupError: string | undefined;
      for (let i = 0; i < uids.length; i += DELETE_GROUP) {
        if (i > 0 && outOfTime()) {
          groupError = 'Ran out of time before finishing; please run the purge again for the rest.';
          failedIds.push(...uids.slice(i).map(idOf));
          break;
        }
        const group = uids.slice(i, i + DELETE_GROUP);
        try {
          // Final safety check at the moment of deleting: flagged messages are never touched.
          keptIds.push(...(await searchUids(client, { uid: toSequenceSet(group), flagged: true })).map(idOf));
          // Only count messages that actually exist; ones already gone are treated as done.
          const existing = await searchUids(client, { uid: toSequenceSet(group), flagged: false });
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
            if (left.has(uid)) failedIds.push(idOf(uid));
            else count++;
          }
        } catch (err) {
          if (count === 0 && failedIds.length === 0) throw err;
          // Earlier groups already succeeded: report them, and everything from here as failed.
          groupError = err instanceof Error ? err.message : 'Delete failed';
          failedIds.push(...uids.slice(i).map(idOf));
          break;
        }
      }

      return {
        status: 200,
        body: {
          success: failedIds.length === 0,
          count,
          failedIds: failedIds.length ? failedIds : undefined,
          keptIds: keptIds.length ? keptIds : undefined,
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
