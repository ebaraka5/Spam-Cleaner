import type { Config } from '@netlify/functions';
import { jsonResponse } from '../lib/http.ts';

/** Tells the app that Yahoo / IMAP is available on this deployment. */
export default async (): Promise<Response> => jsonResponse(200, { ok: true, imap: true });

export const config: Config = { path: '/api/health', method: 'GET' };
