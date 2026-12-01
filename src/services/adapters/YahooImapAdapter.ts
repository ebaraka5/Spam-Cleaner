import type { EmailProviderAdapter, BatchScanResult, DeleteResult } from '../../types/provider.ts';
import { postJson, deleteInChunks } from './proxy.ts';

export interface ImapCredentials {
  user: string;
  pass: string;
  host?: string;
  port?: number;
}

const BACKEND_REQUIRED =
  'IMAP needs the Email Cleaner Node.js server (browsers cannot open IMAP connections). Make sure the full server is deployed, not just the static front end.';

export class YahooImapAdapter implements EmailProviderAdapter {
  private creds: ImapCredentials;

  constructor(creds: ImapCredentials) {
    this.creds = creds;
  }

  async scanBatch(cursor?: string, _queryFilter?: string): Promise<BatchScanResult> {
    return postJson<BatchScanResult>(
      '/api/imap/scan',
      { ...this.creds, cursor },
      {
        fallbackError: 'IMAP scan failed. Please verify your email address and App Password.',
        notJsonError: BACKEND_REQUIRED,
      }
    );
  }

  async deleteBatch(messageIds: string[], permanent: boolean = false): Promise<DeleteResult> {
    if (!messageIds || messageIds.length === 0) return { success: true, count: 0 };
    return deleteInChunks(messageIds, (chunk) =>
      postJson<DeleteResult>(
        '/api/imap/delete',
        { ...this.creds, messageIds: chunk, permanent },
        { fallbackError: 'IMAP delete failed.', notJsonError: BACKEND_REQUIRED }
      ),
      // 500 per request: one IMAP group, comfortably inside a serverless function's time limit.
      500
    );
  }

  async getAccountInfo() {
    return {
      email: this.creds.user || 'Yahoo Account',
      name: 'Yahoo Mail User',
      provider: 'yahoo' as const,
    };
  }
}
