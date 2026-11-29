import { postJson, deleteInChunks } from './proxy.ts';
import type { EmailProviderAdapter, BatchScanResult, DeleteResult } from '../../types/provider.ts';
import { gmailScan, gmailDelete } from '../../shared/gmailApi.ts';

/**
 * Talks to the Gmail API directly from the browser, so the access token never
 * passes through our server. The server proxy is only used if the browser
 * cannot reach Google at all (network error, blocked request).
 */
const isNetworkError = (err: unknown) => err instanceof TypeError;

export class GmailAdapter implements EmailProviderAdapter {
  private accessToken: string;

  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  async scanBatch(cursor?: string, queryFilter: string = 'in:inbox'): Promise<BatchScanResult> {
    try {
      return await gmailScan(this.accessToken, cursor, queryFilter);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      return postJson<BatchScanResult>('/api/gmail/scan', { cursor, queryFilter }, {
        token: this.accessToken,
        fallbackError: 'Scan failed',
      });
    }
  }

  async deleteBatch(messageIds: string[], permanent: boolean = false): Promise<DeleteResult> {
    if (!messageIds || messageIds.length === 0) return { success: true, count: 0 };
    try {
      return await gmailDelete(this.accessToken, messageIds, permanent);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      return deleteInChunks(messageIds, (chunk) =>
        postJson<DeleteResult>('/api/gmail/delete', { messageIds: chunk, permanent }, {
          token: this.accessToken,
          fallbackError: 'Delete failed',
        })
      );
    }
  }

  async getAccountInfo() {
    try {
      const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        headers: { Authorization: `Bearer ${this.accessToken}` },
      });
      if (res.ok) {
        const data = await res.json();
        return {
          email: data.emailAddress || 'Google Gmail Account',
          name: data.emailAddress ? data.emailAddress.split('@')[0] : 'Gmail User',
          provider: 'google' as const,
        };
      }
    } catch {
      // Fallback below
    }
    return { email: 'Google Gmail Account', name: 'Gmail User', provider: 'google' as const };
  }
}
