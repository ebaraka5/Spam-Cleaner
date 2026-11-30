import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { gmailScan, gmailDelete } from './src/shared/gmailApi.ts';
import { graphScan, graphDelete } from './src/shared/graphApi.ts';
import { ApiError } from './src/shared/aggregate.ts';
import { imapScan, imapDelete } from './server-lib/imap.ts';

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
// IMAP (Yahoo and other allow-listed providers); logic shared with the Netlify Functions
// ==========================================
app.post('/api/imap/scan', async (req: Request, res: Response) => {
  const { status, body } = await imapScan(req.body, { batchSize: IMAP_BATCH });
  res.status(status).json(body);
});

app.post('/api/imap/delete', async (req: Request, res: Response) => {
  const { status, body } = await imapDelete(req.body);
  res.status(status).json(body);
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
