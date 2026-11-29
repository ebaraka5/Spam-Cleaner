import type { EmailProviderAdapter, BatchScanResult, DeleteResult } from '../../types/provider.ts';
import { gmailScan, gmailDelete } from '../../shared/gmailApi.ts';

/**
 * Talks to the Gmail API directly from the browser, so the access token never
 * passes through our server. The server proxy is only used if the browser
 * cannot reach Google at all (network error, blocked request).
 */
async function viaProxy<T>(path: string, token: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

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
      return viaProxy<BatchScanResult>('/api/gmail/scan', this.accessToken, { cursor, queryFilter });
    }
  }

  async deleteBatch(messageIds: string[], permanent: boolean = false): Promise<DeleteResult> {
    if (!messageIds || messageIds.length === 0) return { success: true, count: 0 };
    try {
      return await gmailDelete(this.accessToken, messageIds, permanent);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      return viaProxy<DeleteResult>('/api/gmail/delete', this.accessToken, { messageIds, permanent });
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
