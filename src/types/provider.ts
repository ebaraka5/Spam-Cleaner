// types/provider.ts

export type ProviderType = 'google' | 'microsoft' | 'yahoo' | 'demo';

export interface DomainGroup {
  count: number;
  messageIds: string[]; // string IDs for Gmail/Graph, UIDs for IMAP
  sampleSubjects?: string[];
  sampleSenders?: string[];
  lastDate?: string;
  category?: 'newsletters' | 'promotions' | 'social' | 'notifications' | 'receipts' | 'finance' | 'other';
  isSafeSender?: boolean;
  isProtected?: boolean;
  estimatedSizeKb?: number;
  /** Starred (Gmail) or flagged (Outlook/Yahoo) messages from this sender: never deleted, not in messageIds. */
  starredKept?: number;
}

export interface BatchScanResult {
  domains: Record<string, DomainGroup>;
  nextCursor: string | null; // pageToken (Gmail), @odata.nextLink (Graph), or UID cursor (Yahoo)
  totalScanned: number;
  /** Messages listed but whose details could not be fetched (e.g. after repeated rate limiting). */
  skipped?: number;
  batchNumber?: number;
  recentPreviews?: MessagePreview[];
}

export interface DeleteResult {
  /** True only when every requested message was deleted. */
  success: boolean;
  /** Number of messages actually deleted / trashed. */
  count: number;
  /** Message IDs that could not be deleted (they stay in the mailbox). */
  failedIds?: string[];
  /** Messages skipped because they were starred/flagged when the delete ran (checked fresh). */
  keptIds?: string[];
  error?: string;
}

export interface EmailProviderAdapter {
  scanBatch(cursor?: string, queryFilter?: string): Promise<BatchScanResult>;
  deleteBatch(messageIds: string[], permanent?: boolean): Promise<DeleteResult>;
  getAccountInfo?(): Promise<{ email: string; name?: string; provider: ProviderType }>;
}

export interface EmailAccount {
  id: string;
  provider: ProviderType;
  email: string;
  name?: string;
  avatarUrl?: string;
  isConnected: boolean;
  accessToken?: string;
  /** Outlook only: 'msal' = "Sign in with Microsoft" (token renewed automatically), 'token' = pasted token. */
  authMethod?: 'msal' | 'token';
  imapConfig?: {
    user: string;
    pass: string;
    host?: string;
    port?: number;
  };
}

export interface MessagePreview {
  id: string;
  sender: string;
  subject: string;
  date: string;
  snippet?: string;
}
