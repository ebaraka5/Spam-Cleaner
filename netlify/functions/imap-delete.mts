import type { Config } from '@netlify/functions';
import { imapDelete } from '../../server-lib/imap.ts';
import { jsonResponse, readJsonBody } from '../lib/http.ts';

/** Yahoo / IMAP move-to-Trash or permanent delete on Netlify (time-limited, like imap-scan). */
export default async (req: Request): Promise<Response> => {
  const body = await readJsonBody(req);
  if (!body) return jsonResponse(400, { error: 'Invalid request body' });
  const { status, body: result } = await imapDelete(body, { timeBudgetMs: 6_500 });
  return jsonResponse(status, result);
};

export const config: Config = {
  path: '/api/imap/delete',
  method: 'POST',
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
