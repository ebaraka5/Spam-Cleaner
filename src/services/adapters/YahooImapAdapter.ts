import type { EmailProviderAdapter, BatchScanResult, DeleteResult } from '../../types/provider.ts';

export interface ImapCredentials {
  user: string;
  pass: string;
  host?: string;
  port?: number;
}

const BACKEND_REQUIRED =
  'IMAP needs the Email Cleaner Node.js server (browsers cannot open IMAP connections). Make sure the full server is deployed, not just the static front end.';

async function post<T>(path: string, body: unknown, fallbackError: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(BACKEND_REQUIRED);
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) throw new Error(BACKEND_REQUIRED);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || fallbackError);
  return data as T;
}

export class YahooImapAdapter implements EmailProviderAdapter {
  private creds: ImapCredentials;

  constructor(creds: ImapCredentials) {
    this.creds = creds;
  }

  async scanBatch(cursor?: string, _queryFilter?: string): Promise<BatchScanResult> {
    return post<BatchScanResult>(
      '/api/imap/scan',
      { ...this.creds, cursor },
      'IMAP scan failed. Please verify your email address and App Password.'
    );
  }

  async deleteBatch(messageIds: string[], permanent: boolean = false): Promise<DeleteResult> {
    if (!messageIds || messageIds.length === 0) return { success: true, count: 0 };
    return post<DeleteResult>('/api/imap/delete', { ...this.creds, messageIds, permanent }, 'IMAP delete failed.');
  }

  async getAccountInfo() {
    return {
      email: this.creds.user || 'Yahoo Account',
      name: 'Yahoo Mail User',
      provider: 'yahoo' as const,
    };
  }
}
