import type { EmailProviderAdapter, BatchScanResult, DeleteResult } from '../../types/provider.ts';
import { graphScan, graphDelete } from '../../shared/graphApi.ts';

export const MS_MOCK_TOKEN = 'mock_ms_graph_token_demo_mode';

/**
 * Talks to Microsoft Graph directly from the browser (Graph supports CORS), so
 * the access token never passes through our server unless the browser cannot
 * reach Graph at all.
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

export class MicrosoftGraphAdapter implements EmailProviderAdapter {
  private accessToken: string;

  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  async scanBatch(cursor?: string, queryFilter?: string): Promise<BatchScanResult> {
    if (this.accessToken === MS_MOCK_TOKEN) {
      return {
        domains: {
          'teams.microsoft.com': {
            count: 24,
            messageIds: Array.from({ length: 24 }, (_, i) => `ms_teams_${i}`),
            sampleSubjects: ['You were mentioned in General', 'New message from Sarah'],
            sampleSenders: ['notifications@teams.microsoft.com'],
            category: 'notifications',
            isSafeSender: false,
            estimatedSizeKb: 650,
          },
          'sharepointonline.com': {
            count: 18,
            messageIds: Array.from({ length: 18 }, (_, i) => `ms_sp_${i}`),
            sampleSubjects: ['Quarterly Report was updated', 'Access request approved'],
            sampleSenders: ['no-reply@sharepointonline.com'],
            category: 'notifications',
            isSafeSender: false,
            estimatedSizeKb: 450,
          },
          'newsletters.bloomberg.com': {
            count: 32,
            messageIds: Array.from({ length: 32 }, (_, i) => `ms_bb_${i}`),
            sampleSubjects: ['Markets Today', 'Evening Wrap-Up'],
            sampleSenders: ['digest@newsletters.bloomberg.com'],
            category: 'newsletters',
            isSafeSender: false,
            estimatedSizeKb: 890,
          },
        },
        nextCursor: null,
        totalScanned: 74,
      };
    }

    try {
      return await graphScan(this.accessToken, cursor, queryFilter);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      return viaProxy<BatchScanResult>('/api/graph/scan', this.accessToken, { cursor, queryFilter });
    }
  }

  async deleteBatch(messageIds: string[], permanent: boolean = false): Promise<DeleteResult> {
    if (!messageIds || messageIds.length === 0) return { success: true, count: 0 };
    if (this.accessToken === MS_MOCK_TOKEN) {
      return { success: true, count: messageIds.length };
    }
    try {
      return await graphDelete(this.accessToken, messageIds, permanent);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      return viaProxy<DeleteResult>('/api/graph/delete', this.accessToken, { messageIds, permanent });
    }
  }

  async getAccountInfo() {
    return {
      email: 'Microsoft Outlook Account',
      name: 'Outlook / Office 365 User',
      provider: 'microsoft' as const,
    };
  }
}
