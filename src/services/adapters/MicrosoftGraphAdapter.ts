import { postJson, deleteInChunks } from './proxy.ts';
import type { EmailProviderAdapter, BatchScanResult, DeleteResult } from '../../types/provider.ts';
import { graphScan, graphDelete } from '../../shared/graphApi.ts';
import { ApiError } from '../../shared/aggregate.ts';

export const MS_MOCK_TOKEN = 'mock_ms_graph_token_demo_mode';

/**
 * Talks to Microsoft Graph directly from the browser (Graph supports CORS), so
 * the access token never passes through our server unless the browser cannot
 * reach Graph at all.
 */
const isNetworkError = (err: unknown) => err instanceof TypeError;

export class MicrosoftGraphAdapter implements EmailProviderAdapter {
  private accessToken: string;
  private tokenProvider?: () => Promise<string | null>;

  /**
   * @param tokenProvider For "Sign in with Microsoft": returns a current token (renewed
   * silently by MSAL), or null when the user must sign in again.
   */
  constructor(accessToken: string, tokenProvider?: () => Promise<string | null>) {
    this.accessToken = accessToken;
    this.tokenProvider = tokenProvider;
  }

  private async token(): Promise<string> {
    if (!this.tokenProvider) return this.accessToken;
    const fresh = await this.tokenProvider();
    if (!fresh) {
      throw new ApiError('Your Microsoft sign-in has expired. Please sign in with Microsoft again.', 401);
    }
    this.accessToken = fresh;
    return fresh;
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

    const token = await this.token();
    try {
      return await graphScan(token, cursor, queryFilter);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      return postJson<BatchScanResult>('/api/graph/scan', { cursor, queryFilter }, {
        token: this.accessToken,
        fallbackError: 'Scan failed',
      });
    }
  }

  async deleteBatch(messageIds: string[], permanent: boolean = false): Promise<DeleteResult> {
    if (!messageIds || messageIds.length === 0) return { success: true, count: 0 };
    if (this.accessToken === MS_MOCK_TOKEN) {
      return { success: true, count: messageIds.length };
    }
    const token = await this.token();
    try {
      return await graphDelete(token, messageIds, permanent);
    } catch (err) {
      if (!isNetworkError(err)) throw err;
      return deleteInChunks(messageIds, (chunk) =>
        postJson<DeleteResult>('/api/graph/delete', { messageIds: chunk, permanent }, {
          token: this.accessToken,
          fallbackError: 'Delete failed',
        })
      );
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
