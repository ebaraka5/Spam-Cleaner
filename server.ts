import express, { NextFunction, Request, Response } from 'express';
import { ImapFlow } from 'imapflow';
import path from 'path';
import { fileURLToPath } from 'url';
import { gmailScan, gmailDelete } from './src/shared/gmailApi.ts';
import { graphScan, graphDelete } from './src/shared/graphApi.ts';
import { aggregateMessages, ApiError, type RawMessage } from './src/shared/aggregate.ts';
import { isAllowedImapHost, IMAP_PORT, DEFAULT_IMAP_HOST } from './src/shared/imapHosts.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Hosts like Render, Railway and Fly.io tell us which port to use.
const PORT = Number(process.env.PORT) || 3000;
const IMAP_BATCH = 500;

// Behind the hosting provider's proxy, so req.ip is the real client address.
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Basic hardening headers. Other sites can't frame the app, so the purge buttons can't be click-jacked.
app.use((_req: Request, res: Response, next: NextFunction) => {
  // SAMEORIGIN, not DENY: Microsoft sign-in renews tokens in a hidden same-site frame.
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '2mb' }));

// ==========================================
// RATE LIMITING (simple in-memory, per client IP)
// ==========================================
function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, windowMs).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count++;
    if (entry.count > max) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000));
      return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
    }
    next();
  };
}

app.use('/api', rateLimit(240, 60_000));
// IMAP logins are expensive and could be abused for password guessing, so limit them harder.
app.use('/api/imap', rateLimit(60, 60_000));

const bearer = (req: Request) => req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() || '';

const sendError = (res: Response, err: unknown, fallback: string) => {
  const status = err instanceof ApiError && [400, 401, 403, 404, 429].includes(err.status) ? err.status : 500;
  const message = err instanceof Error && err.message ? err.message : fallback;
  console.error(fallback, message);
  res.status(status).json({ error: message });
};

const validIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.length <= 20_000 && ids.every((id) => typeof id === 'string' && id.length < 512);

// ==========================================
// GMAIL (fallback proxy; the browser normally calls Google directly)
// ==========================================
app.post('/api/gmail/scan', async (req: Request, res: Response) => {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Missing Gmail authorization Bearer token' });
  try {
    const cursor = typeof req.body.cursor === 'string' ? req.body.cursor : undefined;
    const query = typeof req.body.queryFilter === 'string' ? req.body.queryFilter : 'in:inbox';
    res.json(await gmailScan(token, cursor, query));
  } catch (err) {
    sendError(res, err, 'Failed to scan Gmail inbox');
  }
});

app.post('/api/gmail/delete', async (req: Request, res: Response) => {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Missing Gmail authorization Bearer token' });
  if (!validIds(req.body.messageIds)) return res.status(400).json({ error: 'No valid message IDs specified' });
  try {
    res.json(await gmailDelete(token, req.body.messageIds, req.body.permanent === true));
  } catch (err) {
    sendError(res, err, 'Failed to delete Gmail messages');
  }
});

// ==========================================
// MICROSOFT GRAPH (fallback proxy)
// ==========================================
app.post('/api/graph/scan', async (req: Request, res: Response) => {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Missing Microsoft Graph access token' });
  try {
    const cursor = typeof req.body.cursor === 'string' ? req.body.cursor : undefined;
    const query = typeof req.body.queryFilter === 'string' ? req.body.queryFilter : undefined;
    res.json(await graphScan(token, cursor, query));
  } catch (err) {
    sendError(res, err, 'Failed to scan Microsoft mailbox');
  }
});

app.post('/api/graph/delete', async (req: Request, res: Response) => {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Missing Microsoft Graph access token' });
  if (!validIds(req.body.messageIds)) return res.status(400).json({ error: 'No valid message IDs specified' });
  try {
    res.json(await graphDelete(token, req.body.messageIds, req.body.permanent === true));
  } catch (err) {
    sendError(res, err, 'Failed to delete Microsoft messages');
  }
});

// ==========================================
// IMAP (Yahoo and other allow-listed providers)
// ==========================================
/**
 * Test-only: the end-to-end tests run a fake IMAP server on localhost. Honoured ONLY when
 * NODE_ENV is exactly "test" (production hosts set NODE_ENV=production), so it can't be used
 * to point the server at arbitrary hosts in a real deployment.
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
function toSequenceSet(uids: number[]): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    parts.push(start === sorted[i] ? String(start) : `${start}:${sorted[i]}`);
  }
  return parts.join(',');
}

function sendImapError(res: Response, err: unknown, fallback: string) {
  const e = err as { message?: string; authenticationFailed?: boolean; responseText?: string };
  const text = `${e?.message || ''} ${e?.responseText || ''}`;
  const authFailed = e?.authenticationFailed || /authenticat|invalid credentials|login failed/i.test(text);
  if (!authFailed) console.error(fallback, e?.message);
  res.status(authFailed ? 401 : 500).json({
    error: authFailed
      ? 'Sign-in failed. Check your email address and App Password (a normal account password will not work).'
      : e?.message || fallback,
  });
}

async function searchUids(client: ImapFlow, query: Parameters<ImapFlow['search']>[0]): Promise<number[]> {
  const result = await client.search(query, { uid: true });
  return Array.isArray(result) ? result : [];
}

app.post('/api/imap/scan', async (req: Request, res: Response) => {
  const client = imapClient(req.body);
  if (typeof client === 'string') return res.status(400).json({ error: client });

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      // Page by UID rather than sequence number: UIDs don't shift when messages
      // are deleted between batches, so nothing gets skipped or scanned twice.
      const cursor = Number(req.body.cursor);
      const allUids = await searchUids(client, { all: true });
      const remaining = Number.isFinite(cursor) && cursor > 0 ? allUids.filter((u) => u < cursor) : allUids;
      const batch = remaining.slice(-IMAP_BATCH); // newest first

      if (batch.length === 0) {
        return res.json({ domains: {}, nextCursor: null, totalScanned: 0, recentPreviews: [] });
      }

      const messages: RawMessage[] = [];
      for await (const message of client.fetch(toSequenceSet(batch), { envelope: true, uid: true, size: true }, { uid: true })) {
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
      messages.sort((a, b) => Number(b.id) - Number(a.id));

      const { domains, recentPreviews } = aggregateMessages(messages);
      res.json({
        domains,
        nextCursor: remaining.length > batch.length ? String(batch[0]) : null,
        totalScanned: messages.length,
        recentPreviews,
      });
    } finally {
      lock.release();
    }
  } catch (err) {
    sendImapError(res, err, 'Failed to connect or scan via IMAP');
  } finally {
    await client.logout().catch(() => client.close());
  }
});

app.post('/api/imap/delete', async (req: Request, res: Response) => {
  if (!validIds(req.body.messageIds)) return res.status(400).json({ error: 'No valid message UIDs provided' });
  const uids = (req.body.messageIds as string[]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (uids.length === 0) return res.status(400).json({ error: 'No valid message UIDs provided' });
  const permanent = req.body.permanent === true;

  const client = imapClient(req.body);
  if (typeof client === 'string') return res.status(400).json({ error: client });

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
      const GROUP = 500;
      let count = 0;
      const failedIds: string[] = [];
      let groupError: string | undefined;
      for (let i = 0; i < uids.length; i += GROUP) {
        const group = uids.slice(i, i + GROUP);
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

      res.json({
        success: failedIds.length === 0,
        count,
        failedIds: failedIds.length ? failedIds : undefined,
        error: failedIds.length ? groupError || 'Some messages could not be removed' : undefined,
      });
    } finally {
      lock.release();
    }
  } catch (err) {
    sendImapError(res, err, 'Failed to delete messages via IMAP');
  } finally {
    await client.logout().catch(() => client.close());
  }
});

// Lets the front end tell whether it's running with this server (IMAP available) or as a
// static site (e.g. Netlify), where the Yahoo/IMAP option can't work.
app.get('/api/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, imap: true });
});

app.use('/api', (_req: Request, res: Response) => res.status(404).json({ error: 'Not found' }));

// Malformed or oversized JSON bodies: answer in JSON like every other API error.
app.use('/api', (err: { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
  if (!err) return next();
  const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
  res.status(status).json({
    error: err.type === 'entity.too.large' ? 'Request too large' : status === 400 ? 'Invalid request body' : 'Server error',
  });
});

// ==========================================
// VITE OR STATIC SERVING
// ==========================================
async function startServer() {
  // Tests also run against the built app (NODE_ENV=test + SERVE_BUILT_APP=1).
  if (process.env.NODE_ENV !== 'production' && process.env.SERVE_BUILT_APP !== '1') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Email Cleaner server running on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
