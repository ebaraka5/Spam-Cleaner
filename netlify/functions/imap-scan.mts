import type { Config } from '@netlify/functions';
import { imapScan } from '../../server-lib/imap.ts';
import { jsonResponse, readJsonBody } from '../lib/http.ts';

/**
 * Yahoo / IMAP scan on Netlify. Same logic as the Node server, but each request stops
 * starting new work after ~6.5s so it finishes inside Netlify's function time limit;
 * the next batch carries on from exactly where it stopped.
 */
export default async (req: Request): Promise<Response> => {
  const body = await readJsonBody(req);
  if (!body) return jsonResponse(400, { error: 'Invalid request body' });
  const { status, body: result } = await imapScan(body, { batchSize: 500, timeBudgetMs: 6_500 });
  return jsonResponse(status, result);
};

export const config: Config = {
  path: '/api/imap/scan',
  method: 'POST',
  // IMAP sign-ins are expensive and could be abused for password guessing.
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
