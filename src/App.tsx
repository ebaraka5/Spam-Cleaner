/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Sparkles,
  ShieldCheck,
  AlertCircle,
  Inbox,
  CheckCircle,
  Loader2,
  Trash2,
  Layers,
  ArrowRight,
  RefreshCw
} from 'lucide-react';
import type {
  ProviderType,
  DomainGroup,
  EmailAccount,
  EmailProviderAdapter,
  BatchScanResult,
  MessagePreview
} from './types/provider.ts';
import { GmailAdapter } from './services/adapters/GmailAdapter.ts';
import { MicrosoftGraphAdapter } from './services/adapters/MicrosoftGraphAdapter.ts';
import { YahooImapAdapter } from './services/adapters/YahooImapAdapter.ts';
import { checkImapAvailable } from './services/serverStatus.ts';
import { DemoAdapter } from './services/adapters/DemoAdapter.ts';
import { initAuth, logout as googleLogout, getStoredToken, setStoredToken, getStoredEmail, setStoredEmail } from './services/firebaseAuth.ts';
import { triggerPurgeConfetti } from './utils/confetti.ts';
import {
  restoreMicrosoftSession,
  getMicrosoftAccessToken,
  microsoftSignOut,
  describeMicrosoftSignInError,
} from './services/microsoftAuth.ts';
import {
  isDomainProtected,
  findProtectingRule,
  loadProtectedDomains,
  saveProtectedDomains,
  loadUnprotectedDomains,
  saveUnprotectedDomains,
} from './utils/protection.ts';

import { Header } from './components/Header.tsx';
import { ScanProgressHeader } from './components/ScanProgressHeader.tsx';
import { DomainTable } from './components/DomainTable.tsx';
import { ConfirmationModal } from './components/ConfirmationModal.tsx';
import { DomainDetailsModal } from './components/DomainDetailsModal.tsx';
import { ConnectModal } from './components/ConnectModal.tsx';

interface ProviderState {
  domains: Record<string, DomainGroup>;
  cursor: string | null;
  totalScanned: number;
  batchNumber: number;
  totalCleaned: number;
  /** Space actually freed: permanently deleted mail. */
  reclaimedStorageMb: number;
  /** Mail moved to Trash still counts against the quota until the Trash is emptied. */
  pendingStorageMb: number;
  hasMore: boolean;
  protectedDomains: Set<string>;
  /** Important senders the user explicitly unprotected (not auto-protected again). */
  unprotectedDomains: Set<string>;
}

const DEFAULT_PROVIDER_STATE: ProviderState = {
  domains: {},
  cursor: null,
  totalScanned: 0,
  batchNumber: 0,
  totalCleaned: 0,
  reclaimedStorageMb: 0,
  pendingStorageMb: 0,
  hasMore: true,
  protectedDomains: new Set(),
  unprotectedDomains: new Set(),
};

// Outlook and Yahoo credentials are deliberately never stored, so after a reload only
// Gmail (whose token survives in this tab's sessionStorage) or the demo can be restored.
const getInitialProvider = (): ProviderType => {
  try {
    const saved = sessionStorage.getItem('ec_active_provider');
    if (saved === 'demo') return 'demo';
    // 'google' is also saved just before the redirect sign-in, so the user returns to that tab.
    if (saved === 'google' || getStoredToken()) return 'google';
  } catch {
    // ignore
  }
  return 'demo';
};

export default function App() {
  const initialGoogleToken = getStoredToken();
  const initialGoogleEmail = getStoredEmail();

  const [currentProvider, setCurrentProvider] = useState<ProviderType>(getInitialProvider);
  const [accounts, setAccounts] = useState<Record<ProviderType, EmailAccount>>({
    google: {
      id: 'google',
      provider: 'google',
      email: initialGoogleEmail || (initialGoogleToken ? 'Google Account' : 'Not Connected'),
      isConnected: !!initialGoogleToken,
      accessToken: initialGoogleToken || undefined,
    },
    microsoft: { id: 'microsoft', provider: 'microsoft', email: 'Not Connected', isConnected: false },
    yahoo: { id: 'yahoo', provider: 'yahoo', email: 'Not Connected', isConnected: false },
    demo: { id: 'demo', provider: 'demo', email: 'alex.demo.user@example.com', name: 'Demo Inbox (2,500 Emails)', isConnected: true },
  });

  // Track if a provider has already executed an automatic scan in this session to prevent looping
  const hasAutoScannedRef = useRef<Record<ProviderType, boolean>>({
    google: false,
    microsoft: false,
    yahoo: false,
    demo: false,
  });

  // Independent state per provider
  const [states, setStates] = useState<Record<ProviderType, ProviderState>>({
    google: { ...DEFAULT_PROVIDER_STATE, protectedDomains: loadProtectedDomains('google'), unprotectedDomains: loadUnprotectedDomains('google') },
    microsoft: { ...DEFAULT_PROVIDER_STATE, protectedDomains: loadProtectedDomains('microsoft'), unprotectedDomains: loadUnprotectedDomains('microsoft') },
    yahoo: { ...DEFAULT_PROVIDER_STATE, protectedDomains: loadProtectedDomains('yahoo'), unprotectedDomains: loadUnprotectedDomains('yahoo') },
    demo: { ...DEFAULT_PROVIDER_STATE, protectedDomains: loadProtectedDomains('demo'), unprotectedDomains: loadUnprotectedDomains('demo') },
  });

  const [selectedDomainNames, setSelectedDomainNames] = useState<Set<string>>(new Set());
  const [isScanning, setIsScanning] = useState(false);
  const [isAutoScanning, setIsAutoScanning] = useState(false);
  const autoScanRef = useRef(false);

  // Scan folder scope filter and previews
  // Each provider keeps its own scope, so a cursor is never reused with a different filter.
  const [queryFilters, setQueryFilters] = useState<Record<ProviderType, string>>({
    google: 'in:inbox',
    microsoft: 'in:inbox',
    yahoo: 'in:inbox',
    demo: 'in:inbox',
  });
  const [recentPreviews, setRecentPreviews] = useState<Record<ProviderType, MessagePreview[]>>({
    google: [],
    microsoft: [],
    yahoo: [],
    demo: [],
  });

  // Modals state
  const [isConnectModalOpen, setIsConnectModalOpen] = useState(false);
  // null while checking; false on static hosting, where Yahoo/IMAP can't work.
  const [imapAvailable, setImapAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    checkImapAvailable().then(setImapAvailable);
  }, []);
  const yahooUnavailable = currentProvider === 'yahoo' && imapAvailable === false;
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [domainsToPurge, setDomainsToPurge] = useState<Array<{ domain: string; group: DomainGroup }>>([]);

  const [inspectDomain, setInspectDomain] = useState<{ domain: string; group: DomainGroup } | null>(null);
  const [toastMessage, setToastMessage] = useState<{ title: string; subtitle?: string; type: 'success' | 'error' | 'info' } | null>(null);

  // Synchronized refs to completely eliminate any React stale closure bugs during async scans
  const currentProviderRef = useRef<ProviderType>(currentProvider);
  currentProviderRef.current = currentProvider;

  const accountsRef = useRef<Record<ProviderType, EmailAccount>>(accounts);
  accountsRef.current = accounts;

  const statesRef = useRef<Record<ProviderType, ProviderState>>(states);
  statesRef.current = states;

  const queryFiltersRef = useRef<Record<ProviderType, string>>(queryFilters);
  queryFiltersRef.current = queryFilters;

  const isScanningRef = useRef<boolean>(isScanning);
  isScanningRef.current = isScanning;

  // Active state shortcuts
  const activeState = states[currentProvider];
  const activeAccount = accounts[currentProvider];

  // Show toast notification
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((title: string, subtitle?: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToastMessage({ title, subtitle, type });
    // Restart the timer so a new toast isn't dismissed early by an older one's timer.
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), type === 'error' ? 7000 : 4500);
  }, []);

  // Bumped whenever a provider's scan results are reset (reset, scope change, connect,
  // disconnect). A scan that started before the bump discards its results.
  const scanGenerationRef = useRef<Record<ProviderType, number>>({ google: 0, microsoft: 0, yahoo: 0, demo: 0 });

  const resetProviderResults = useCallback((provider: ProviderType) => {
    scanGenerationRef.current[provider]++;
    if (currentProviderRef.current === provider) autoScanRef.current = false;
    setStates((prev) => {
      const next = {
        ...prev,
        [provider]: {
          ...DEFAULT_PROVIDER_STATE,
          protectedDomains: prev[provider].protectedDomains,
          unprotectedDomains: prev[provider].unprotectedDomains,
        },
      };
      statesRef.current = next;
      return next;
    });
    setRecentPreviews((prev) => ({ ...prev, [provider]: [] }));
    if (currentProviderRef.current === provider) setSelectedDomainNames(new Set());
  }, []);

  // An expired or rejected credential: drop it and ask the user to reconnect, instead of
  // failing every request from now on.
  const handleAuthExpired = useCallback((provider: ProviderType, failedToken?: string, reason?: string) => {
    if (provider === 'demo') return;
    // The user may have reconnected while the failing request was in flight.
    const currentToken = accountsRef.current[provider].accessToken;
    if (failedToken && currentToken && currentToken !== failedToken) return;
    if (provider === 'google') setStoredToken(null);
    if (provider === 'microsoft' && accountsRef.current.microsoft.authMethod === 'msal') {
      microsoftSignOut().catch(() => {});
    }
    autoScanRef.current = false;
    const disconnected: EmailAccount = {
      ...accountsRef.current[provider],
      isConnected: false,
      accessToken: undefined,
      imapConfig: undefined,
    };
    accountsRef.current = { ...accountsRef.current, [provider]: disconnected };
    setAccounts((prev) => ({ ...prev, [provider]: disconnected }));
    showToast(
      provider === 'yahoo' ? 'Sign-in Failed' : 'Session Expired',
      provider === 'yahoo'
        ? 'Your email or App Password was rejected. Please connect again.'
        : provider === 'microsoft' && reason
          ? reason
          : 'Your sign-in has expired. Please connect your account again to continue.',
      'error'
    );
    if (currentProviderRef.current === provider) setIsConnectModalOpen(true);
  }, [showToast]);

  // Factory to instantiate the correct EmailProviderAdapter given explicit provider & token
  const getAdapterFor = useCallback((provider: ProviderType, tokenOverride?: string): EmailProviderAdapter => {
    switch (provider) {
      case 'google': {
        const token = tokenOverride || accountsRef.current.google.accessToken || getStoredToken();
        if (!token) throw new Error('Gmail account not connected. Please sign in first.');
        return new GmailAdapter(token);
      }
      case 'microsoft': {
        const token = tokenOverride || accountsRef.current.microsoft.accessToken;
        if (!token) throw new Error('Microsoft account not connected. Please sign in with Microsoft.');
        // Signed in with Microsoft: let MSAL hand out a fresh token for every request.
        return accountsRef.current.microsoft.authMethod === 'msal'
          ? new MicrosoftGraphAdapter(token, getMicrosoftAccessToken)
          : new MicrosoftGraphAdapter(token);
      }
      case 'yahoo': {
        const creds = accountsRef.current.yahoo.imapConfig;
        if (!creds || !creds.user || !creds.pass) {
          throw new Error('Yahoo account not connected. Please provide email and App Password.');
        }
        return new YahooImapAdapter(creds);
      }
      case 'demo':
      default:
        return new DemoAdapter();
    }
  }, []);

  // Scan single batch (up to 500 emails) with explicit provider & token overrides
  const scanBatch = useCallback(
    async (
      cursorOverride?: string | null,
      filterOverride?: string,
      providerOverride?: ProviderType,
      tokenOverride?: string
    ): Promise<BatchScanResult | null> => {
      const targetProvider = providerOverride || currentProviderRef.current;
      const targetAccount = accountsRef.current[targetProvider];
      const storedGoogleToken = targetProvider === 'google' ? getStoredToken() : undefined;
      const targetToken = tokenOverride || targetAccount?.accessToken || storedGoogleToken;

      const isAccountActuallyConnected =
        targetProvider === 'demo'
          ? true
          : targetProvider === 'google'
            ? !!(targetToken || targetAccount?.isConnected || storedGoogleToken)
            : targetProvider === 'yahoo'
              ? !!(targetAccount?.imapConfig?.pass || targetAccount?.isConnected)
              : !!(targetToken || targetAccount?.isConnected);

      if (!isAccountActuallyConnected) {
        showToast('Account Required', `Please connect your ${targetProvider.toUpperCase()} account to scan emails.`, 'info');
        setIsConnectModalOpen(true);
        return null;
      }

      // Self-heal account state if we have a valid token
      if (targetToken && (!targetAccount.isConnected || !targetAccount.accessToken)) {
        targetAccount.isConnected = true;
        targetAccount.accessToken = targetToken;
        const storedEmail = targetProvider === 'google' ? getStoredEmail() : undefined;
        if (storedEmail && (!targetAccount.email || targetAccount.email === 'Not Connected')) {
          targetAccount.email = storedEmail;
        }
        setAccounts((prev) => ({
          ...prev,
          [targetProvider]: {
            ...prev[targetProvider],
            isConnected: true,
            accessToken: targetToken,
            email: storedEmail || prev[targetProvider].email,
          },
        }));
      }

      if (isScanningRef.current) {
        return null;
      }

      const currentState = statesRef.current[targetProvider];
      // Without an explicit cursor, a finished scan must not silently restart from the top
      // (that would count every email twice).
      if (cursorOverride === undefined && currentState.batchNumber > 0 && !currentState.hasMore) {
        showToast('Scan Complete', 'Every email in this scope has already been scanned. Use Reset to start over.', 'info');
        return null;
      }

      const generation = scanGenerationRef.current[targetProvider];
      setIsScanning(true);
      isScanningRef.current = true;
      try {
        const adapter = getAdapterFor(targetProvider, targetToken || undefined);
        const cursorToUse = cursorOverride !== undefined ? cursorOverride : currentState.cursor;
        const filterToUse = filterOverride !== undefined ? filterOverride : queryFiltersRef.current[targetProvider];
        const result = await adapter.scanBatch(cursorToUse || undefined, filterToUse);

        // Results were reset (or the account changed) while this batch was in flight.
        if (scanGenerationRef.current[targetProvider] !== generation) {
          return null;
        }

        if (result.skipped && result.skipped > 0) {
          showToast(
            'Some Emails Skipped',
            `${result.skipped} message(s) in this batch could not be read (the provider was rate limiting). Counts may be slightly low; re-scan to include them.`,
            'info'
          );
        }

        // Store previews
        if (result.recentPreviews && result.recentPreviews.length > 0) {
          setRecentPreviews((prev) => ({
            ...prev,
            [targetProvider]: result.recentPreviews || [],
          }));
        }

        // Aggregate domains into targetProvider state
        setStates((prev) => {
          const current = prev[targetProvider];
          const updatedDomains = { ...current.domains };

          for (const [domain, newGroup] of Object.entries(result.domains)) {
            if (!updatedDomains[domain]) {
              updatedDomains[domain] = { ...newGroup, count: newGroup.messageIds.length };
            } else {
              // Copy rather than mutate: the old object may be held by an open dialog.
              const existing = { ...updatedDomains[domain] };
              updatedDomains[domain] = existing;
              const knownIds = new Set(existing.messageIds);
              const freshIds = newGroup.messageIds.filter((id) => !knownIds.has(id));
              existing.messageIds = [...existing.messageIds, ...freshIds];
              existing.count = existing.messageIds.length;
              if (newGroup.starredKept) existing.starredKept = (existing.starredKept || 0) + newGroup.starredKept;
              if (newGroup.estimatedSizeKb && freshIds.length > 0) {
                const share = freshIds.length / Math.max(1, newGroup.messageIds.length);
                existing.estimatedSizeKb = Math.round((existing.estimatedSizeKb || 0) + newGroup.estimatedSizeKb * share);
              }
              const newTime = newGroup.lastDate ? new Date(newGroup.lastDate).getTime() : NaN;
              const oldTime = existing.lastDate ? new Date(existing.lastDate).getTime() : NaN;
              if (!Number.isNaN(newTime) && (Number.isNaN(oldTime) || newTime > oldTime)) {
                existing.lastDate = newGroup.lastDate;
              }

              if (newGroup.sampleSubjects) {
                const combinedSubjects = Array.from(new Set([...(existing.sampleSubjects || []), ...newGroup.sampleSubjects]));
                existing.sampleSubjects = combinedSubjects.slice(0, 5);
              }
              if (newGroup.sampleSenders) {
                const combinedSenders = Array.from(new Set([...(existing.sampleSenders || []), ...newGroup.sampleSenders]));
                existing.sampleSenders = combinedSenders.slice(0, 3);
              }
            }
          }

          // Important senders (banks, payments, receipts, account security) are protected
          // automatically, unless the user deliberately unprotected them before.
          let protectedDomains = current.protectedDomains;
          for (const [domain, group] of Object.entries(result.domains)) {
            if (
              group.isSafeSender &&
              !current.unprotectedDomains.has(domain) &&
              !isDomainProtected(domain, protectedDomains)
            ) {
              if (protectedDomains === current.protectedDomains) protectedDomains = new Set(protectedDomains);
              protectedDomains.add(domain);
            }
          }
          if (protectedDomains !== current.protectedDomains) saveProtectedDomains(targetProvider, protectedDomains);

          const nextState: ProviderState = {
            ...current,
            protectedDomains,
            domains: updatedDomains,
            cursor: result.nextCursor,
            totalScanned: current.totalScanned + result.totalScanned,
            batchNumber: current.batchNumber + 1,
            hasMore: result.nextCursor !== null,
          };

          statesRef.current = {
            ...statesRef.current,
            [targetProvider]: nextState,
          };

          return {
            ...prev,
            [targetProvider]: nextState,
          };
        });

        return result;
      } catch (err: unknown) {
        const error = err as { message?: string; status?: number };
        autoScanRef.current = false;
        setIsAutoScanning(false);
        if (error.status === 401) {
          handleAuthExpired(targetProvider, targetToken || undefined, error.message);
          return null;
        }
        const msg = error.message || 'Could not fetch batch';
        showToast(error.status === 429 ? 'Scan Paused' : 'Scan Failed', msg, error.status === 429 ? 'info' : 'error');

        // Do NOT destroy stored tokens or mark isConnected: false on scan failure.
        // Doing so previously caused a destructive loop where any transient error wiped the connection
        // and triggered "Account Required" toasts. The user remains connected so they can retry or disconnect manually.
        autoScanRef.current = false;
        setIsAutoScanning(false);
        return null;
      } finally {
        setIsScanning(false);
        isScanningRef.current = false;
      }
    },
    [getAdapterFor, showToast, handleAuthExpired]
  );

  // Initialize Firebase Auth Listener for Google
  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token, isFreshSignIn) => {
        const previousToken = accountsRef.current.google.accessToken;
        if (isFreshSignIn && previousToken && previousToken !== token) resetProviderResults('google');
        const updatedGoogle: EmailAccount = {
          id: 'google',
          provider: 'google',
          email: user.email || 'Google User',
          name: user.displayName || undefined,
          isConnected: true,
          accessToken: token,
        };

        setAccounts((prev) => ({
          ...prev,
          google: updatedGoogle,
        }));
        accountsRef.current.google = updatedGoogle;

        // A silent session restore must not yank the user off the tab they were on.
        if (!isFreshSignIn && currentProviderRef.current !== 'google') return;

        if (isFreshSignIn) {
          try {
            sessionStorage.setItem('ec_active_provider', 'google');
          } catch {}
          setCurrentProvider('google');
          currentProviderRef.current = 'google';
          showToast('Google Connected', `Signed in as ${user.email || 'Google User'}.`, 'success');
        }

        // Automatically scan Google messages ONLY ONCE per session
        if (!hasAutoScannedRef.current.google && statesRef.current.google.totalScanned === 0) {
          hasAutoScannedRef.current.google = true;
          scanBatch(null, queryFiltersRef.current.google, 'google', token);
        }
      },
      () => {
        // Only mark disconnected if there is genuinely no stored token
        const existingToken = getStoredToken();
        if (!existingToken) {
          const disconnected: EmailAccount = {
            id: 'google',
            provider: 'google',
            email: 'Not Connected',
            isConnected: false,
            accessToken: undefined,
          };
          setAccounts((prev) => ({
            ...prev,
            google: disconnected,
          }));
          accountsRef.current.google = disconnected;
        }
      },
      (message) => showToast('Google Sign-in Failed', message, 'error')
    );

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [scanBatch, showToast, resetProviderResults]);

  // Microsoft (MSAL): finish a redirect sign-in, or restore this tab's session after a reload.
  const handleConnectMicrosoftRef = useRef<typeof handleConnectMicrosoft | null>(null);
  useEffect(() => {
    let cancelled = false;
    restoreMicrosoftSession()
      .then((restored) => {
        if (cancelled || !restored) return;
        const { session, fresh } = restored;
        if (fresh) {
          handleConnectMicrosoftRef.current?.(session.accessToken, session.email, {
            viaMicrosoftSignIn: true,
            name: session.name,
          });
          return;
        }
        const account: EmailAccount = {
          id: 'microsoft',
          provider: 'microsoft',
          email: session.email,
          name: session.name,
          isConnected: true,
          accessToken: session.accessToken,
          authMethod: 'msal',
        };
        accountsRef.current = { ...accountsRef.current, microsoft: account };
        setAccounts((prev) => ({ ...prev, microsoft: account }));
        let savedProvider: string | null = null;
        try {
          savedProvider = sessionStorage.getItem('ec_active_provider');
        } catch {
          // ignore
        }
        if (savedProvider === 'microsoft') {
          setCurrentProvider('microsoft');
          currentProviderRef.current = 'microsoft';
          if (statesRef.current.microsoft.totalScanned === 0) {
            scanBatch(null, queryFiltersRef.current.microsoft, 'microsoft', session.accessToken);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          showToast('Microsoft Sign-in Failed', describeMicrosoftSignInError(err), 'error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scanBatch, showToast]);

  // Auto scan continuously in 500-batch increments until done or cancelled
  const handleToggleAutoScan = async () => {
    if (isAutoScanning) {
      autoScanRef.current = false;
      setIsAutoScanning(false);
      return;
    }

    if (!activeAccount.isConnected && currentProvider !== 'demo') {
      setIsConnectModalOpen(true);
      return;
    }

    const startState = statesRef.current[currentProvider];
    if (startState.batchNumber > 0 && !startState.hasMore) {
      showToast('Scan Complete', 'Every email in this scope has already been scanned. Use Reset to start over.', 'info');
      return;
    }

    autoScanRef.current = true;
    setIsAutoScanning(true);

    let nextCur: string | null = statesRef.current[currentProvider].cursor;
    const currentToken = currentProvider === 'google' ? (accountsRef.current.google.accessToken || getStoredToken()) : accountsRef.current[currentProvider].accessToken;
    let finished = false;
    let failed = false;
    const loopProvider = currentProvider;
    const loopGeneration = scanGenerationRef.current[loopProvider];
    while (autoScanRef.current && scanGenerationRef.current[loopProvider] === loopGeneration) {
      const res = await scanBatch(nextCur, queryFiltersRef.current[loopProvider], loopProvider, currentToken || undefined);
      if (!res) {
        failed = true;
        break;
      }
      if (!res.nextCursor) {
        finished = true;
        break;
      }
      nextCur = res.nextCursor;
      // Brief breathing delay between batches
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    autoScanRef.current = false;
    setIsAutoScanning(false);
    if (finished) {
      showToast('Auto-Scan Completed', 'All available batches have been aggregated.', 'info');
    } else if (!failed) {
      showToast('Auto-Scan Paused', 'You can resume scanning at any time.', 'info');
    }
  };

  // Reset analysis
  const handleResetScan = async () => {
    if (currentProvider === 'demo') {
      try {
        await new DemoAdapter().resetDemo();
      } catch {
        // ignore
      }
    }
    setIsAutoScanning(false);
    resetProviderResults(currentProvider);
    showToast('Reset Complete', 'Inbox scan state cleared.', 'info');
  };

  // Delete batch execution (moves to trash or permanently deletes)
  const executePurge = async (permanent: boolean) => {
    if (domainsToPurge.length === 0) return;

    // Last line of defence: never send protected domains to the provider.
    const protectedRules = statesRef.current[currentProvider].protectedDomains;
    const targets = domainsToPurge.filter((d) => !isDomainProtected(d.domain, protectedRules));
    if (targets.length === 0) return;

    try {
      const currentToken = currentProvider === 'google'
        ? (accountsRef.current.google.accessToken || getStoredToken())
        : accountsRef.current[currentProvider].accessToken;
      const adapter = getAdapterFor(currentProvider, currentToken || undefined);
      const allMessageIds = targets.flatMap((d) => d.group.messageIds);

      const purgeProvider = currentProvider;
      const result = await adapter.deleteBatch(allMessageIds, permanent);
      const failed = new Set(result.failedIds || []);
      // Starred/flagged at the moment of deleting: kept, and no longer offered for deletion.
      const kept = new Set(result.keptIds || []);
      const deleted = new Set(allMessageIds.filter((id) => !failed.has(id) && !kept.has(id)));

      // Size freed, from the groups as they were when the purge was confirmed.
      let reclaimedKb = 0;
      for (const { group } of targets) {
        const removed = group.messageIds.filter((id) => deleted.has(id)).length;
        reclaimedKb += ((group.estimatedSizeKb || 0) / Math.max(1, group.messageIds.length)) * removed;
      }
      const reclaimedMb = reclaimedKb / 1024;

      // Remove exactly the deleted IDs from the *current* state: a scan may have added
      // more emails to these domains while the dialog was open, and those must stay.
      setStates((prev) => {
        const current = prev[purgeProvider];
        const nextDomains = { ...current.domains };
        for (const { domain } of targets) {
          const group = nextDomains[domain];
          if (!group) continue;
          const remainingIds = group.messageIds.filter((id) => !deleted.has(id) && !kept.has(id));
          const nowStarred = group.messageIds.length - remainingIds.length - group.messageIds.filter((id) => deleted.has(id)).length;
          if (remainingIds.length === group.messageIds.length) continue;
          if (remainingIds.length === 0 && nowStarred === 0 && !group.starredKept) {
            delete nextDomains[domain];
          } else {
            const perMessage = (group.estimatedSizeKb || 0) / Math.max(1, group.messageIds.length);
            nextDomains[domain] = {
              ...group,
              messageIds: remainingIds,
              count: remainingIds.length,
              starredKept: (group.starredKept || 0) + nowStarred,
              estimatedSizeKb: group.estimatedSizeKb !== undefined ? Math.round(perMessage * remainingIds.length) : undefined,
            };
          }
        }

        const nextState: ProviderState = {
          ...current,
          domains: nextDomains,
          totalCleaned: current.totalCleaned + result.count,
          reclaimedStorageMb: current.reclaimedStorageMb + (permanent ? reclaimedMb : 0),
          pendingStorageMb: current.pendingStorageMb + (permanent ? 0 : reclaimedMb),
        };

        statesRef.current = {
          ...statesRef.current,
          [purgeProvider]: nextState,
        };

        return {
          ...prev,
          [purgeProvider]: nextState,
        };
      });

      // Clear selection for domains that no longer exist
      setSelectedDomainNames((prev) => {
        const remaining = statesRef.current[purgeProvider].domains;
        return new Set([...prev].filter((name) => remaining[name]));
      });

      const keptText = kept.size
        ? ` ${kept.size.toLocaleString()} starred/flagged email${kept.size === 1 ? ' was' : 's were'} kept.`
        : '';
      const sizeText =
        reclaimedMb <= 0
          ? ''
          : permanent
            ? ` Freed ~${reclaimedMb.toFixed(1)} MB.`
            : ` ~${reclaimedMb.toFixed(1)} MB will be freed when your Trash is emptied.`;
      if (result.success) {
        triggerPurgeConfetti();
        showToast(
          `${permanent ? 'Deleted' : 'Trashed'} ${result.count.toLocaleString()} Emails`,
          `Cleaned ${targets.length} domain(s).${sizeText}${keptText}`,
          'success'
        );
      } else if (result.count > 0) {
        showToast(
          'Partially Completed',
          `${result.count.toLocaleString()} removed, ${failed.size.toLocaleString()} failed and are still in your mailbox. ${result.error || ''}`.trim(),
          'error'
        );
      } else {
        throw new Error(result.error || 'No emails were deleted');
      }
    } catch (err: unknown) {
      const error = err as { message?: string; status?: number };
      if (error.status === 401) {
        setIsConfirmModalOpen(false);
        handleAuthExpired(currentProvider, accountsRef.current[currentProvider].accessToken);
        return;
      }
      showToast('Purge Failed', error.message || 'Could not delete emails', 'error');
      throw err;
    }
  };

  // Single Domain delete trigger
  const handleDeleteSingleDomain = (domain: string, group: DomainGroup) => {
    if (isDomainProtected(domain, activeState.protectedDomains) || group.count === 0) return;
    setDomainsToPurge([{ domain, group }]);
    setIsConfirmModalOpen(true);
  };

  // Bulk Selected delete trigger
  const handleTriggerBulkDelete = () => {
    const list: Array<{ domain: string; group: DomainGroup }> = [];
    for (const d of selectedDomainNames) {
      if (activeState.domains[d]?.count && !isDomainProtected(d, activeState.protectedDomains)) {
        list.push({ domain: d, group: activeState.domains[d] });
      }
    }
    if (list.length === 0) return;
    setDomainsToPurge(list);
    setIsConfirmModalOpen(true);
  };

  // Toggle domain protection (a rule covers the domain and all of its subdomains)
  const handleToggleProtect = (domain: string) => {
    const current = statesRef.current[currentProvider];
    const nextProtected = new Set(current.protectedDomains);
    const nextUnprotected = new Set(current.unprotectedDomains);
    const coveringRule = findProtectingRule(domain, nextProtected);

    if (coveringRule) {
      nextProtected.delete(coveringRule);
      // Another rule may still cover it (e.g. both "chase.com" and "alerts.chase.com" were added).
      let other: string | undefined;
      while ((other = findProtectingRule(domain, nextProtected))) nextProtected.delete(other);
      // Deliberate choice: don't auto-protect this sender again on the next scan.
      nextUnprotected.add(domain);
      showToast(
        'Domain Unprotected',
        coveringRule === domain
          ? `${domain} can now be selected for purge.`
          : `Removed protection for ${coveringRule} and its subdomains.`,
        'info'
      );
    } else {
      nextProtected.add(domain);
      nextUnprotected.delete(domain);
      // Remove it (and any newly covered subdomains) from the selection
      setSelectedDomainNames((sel) => new Set([...sel].filter((d) => !isDomainProtected(d, nextProtected))));
      showToast('Domain Shielded', `${domain} and its subdomains are protected from deletion.`, 'info');
    }

    saveProtectedDomains(currentProvider, nextProtected);
    saveUnprotectedDomains(currentProvider, nextUnprotected);
    const nextState: ProviderState = { ...current, protectedDomains: nextProtected, unprotectedDomains: nextUnprotected };
    statesRef.current = { ...statesRef.current, [currentProvider]: nextState };
    setStates((prev) => ({
      ...prev,
      [currentProvider]: { ...prev[currentProvider], protectedDomains: nextProtected, unprotectedDomains: nextUnprotected },
    }));
  };

  // Selection handlers
  const handleToggleSelect = (domain: string) => {
    if (isDomainProtected(domain, activeState.protectedDomains)) return;
    setSelectedDomainNames((prev) => {
      const next = new Set(prev);
      if (next.has(domain)) {
        next.delete(domain);
      } else {
        next.add(domain);
      }
      return next;
    });
  };

  const handleSelectAll = (domainList: string[]) => {
    setSelectedDomainNames(
      (prev) => new Set([...prev, ...domainList.filter((d) => !isDomainProtected(d, activeState.protectedDomains))])
    );
  };

  const handleDeselect = (domainList: string[]) => {
    const remove = new Set(domainList);
    setSelectedDomainNames((prev) => new Set([...prev].filter((d) => !remove.has(d))));
  };

  const handleClearSelection = () => {
    setSelectedDomainNames(new Set());
  };

  const handleQueryFilterChange = async (newFilter: string) => {
    const provider = currentProvider;
    setIsAutoScanning(false);
    resetProviderResults(provider);
    queryFiltersRef.current = { ...queryFiltersRef.current, [provider]: newFilter };
    setQueryFilters((prev) => ({ ...prev, [provider]: newFilter }));
    showToast('Scope Updated', 'Switched scan scope. Scanning...', 'info');
    const currentToken = provider === 'google' ? (accountsRef.current.google.accessToken || getStoredToken()) : accountsRef.current[provider].accessToken;
    scanBatch(null, newFilter, provider, currentToken || undefined);
  };

  // Kick off the first scan for a newly connected account, waiting (briefly) for any
  // scan that is still in flight so the request isn't silently dropped.
  const scanWhenIdle = async (provider: ProviderType, token?: string) => {
    autoScanRef.current = false;
    setIsAutoScanning(false);
    for (let waited = 0; isScanningRef.current && waited < 60_000; waited += 250) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    scanBatch(null, queryFiltersRef.current[provider], provider, token);
  };

  // Connect callbacks
  const handleConnectGoogle = (token: string, user: { email: string; name?: string }) => {
    resetProviderResults('google');
    setStoredToken(token);
    if (user.email) {
      setStoredEmail(user.email);
    }
    try {
      sessionStorage.setItem('ec_active_provider', 'google');
    } catch {
      // ignore
    }

    const updatedGoogle: EmailAccount = {
      id: 'google',
      provider: 'google',
      email: user.email,
      name: user.name,
      isConnected: true,
      accessToken: token,
    };

    setAccounts((prev) => ({
      ...prev,
      google: updatedGoogle,
    }));
    accountsRef.current.google = updatedGoogle;

    setCurrentProvider('google');
    currentProviderRef.current = 'google';
    setSelectedDomainNames(new Set());

    showToast('Google Connected', `Signed in as ${user.email}. Scanning your inbox...`, 'success');
    hasAutoScannedRef.current.google = true;
    scanWhenIdle('google', token);

    // A manually pasted token has no profile attached; look up the real address.
    if (!user.email || user.email === 'Connected Google Account') {
      new GmailAdapter(token).getAccountInfo().then((info) => {
        if (accountsRef.current.google.accessToken !== token || info.email === 'Google Gmail Account') return;
        setStoredEmail(info.email);
        setAccounts((prev) => ({ ...prev, google: { ...prev.google, email: info.email } }));
      });
    }
  };

  const handleConnectMicrosoft = (
    token: string,
    email: string,
    options: { viaMicrosoftSignIn?: boolean; name?: string } = {}
  ) => {
    resetProviderResults('microsoft');
    try {
      sessionStorage.setItem('ec_active_provider', 'microsoft');
    } catch {
      // ignore
    }

    const updatedMs: EmailAccount = {
      id: 'microsoft',
      provider: 'microsoft',
      email,
      name: options.name,
      isConnected: true,
      accessToken: token,
      authMethod: options.viaMicrosoftSignIn ? 'msal' : 'token',
    };

    setAccounts((prev) => ({
      ...prev,
      microsoft: updatedMs,
    }));
    accountsRef.current.microsoft = updatedMs;

    setCurrentProvider('microsoft');
    currentProviderRef.current = 'microsoft';
    setSelectedDomainNames(new Set());

    showToast('Microsoft Connected', `Signed in as ${email}. Scanning...`, 'success');
    scanWhenIdle('microsoft', token);
  };

  handleConnectMicrosoftRef.current = handleConnectMicrosoft;

  const handleConnectYahoo = (creds: { user: string; pass: string; host?: string; port?: number }) => {
    resetProviderResults('yahoo');
    try {
      sessionStorage.setItem('ec_active_provider', 'yahoo');
    } catch {
      // ignore
    }

    const updatedYahoo: EmailAccount = {
      id: 'yahoo',
      provider: 'yahoo',
      email: creds.user,
      isConnected: true,
      imapConfig: creds,
    };

    setAccounts((prev) => ({
      ...prev,
      yahoo: updatedYahoo,
    }));
    accountsRef.current.yahoo = updatedYahoo;

    setCurrentProvider('yahoo');
    currentProviderRef.current = 'yahoo';
    setSelectedDomainNames(new Set());

    showToast('Connecting to Mailbox', `Signing in as ${creds.user} and scanning...`, 'info');
    scanWhenIdle('yahoo');
  };

  const handleDisconnectProvider = async (provider: ProviderType) => {
    // Forget this account's scan results so nothing can be purged against a different account later.
    setIsAutoScanning(false);
    resetProviderResults(provider);
    if (provider === 'microsoft') {
      await microsoftSignOut().catch(() => {});
    }
    if (provider === 'google') {
      await googleLogout();
      hasAutoScannedRef.current.google = false;
    }
    const disconnectedAccount: EmailAccount = {
      id: provider,
      provider,
      email: 'Not Connected',
      isConnected: false,
      accessToken: undefined,
      imapConfig: undefined,
    };

    setAccounts((prev) => ({
      ...prev,
      [provider]: disconnectedAccount,
    }));
    accountsRef.current[provider] = disconnectedAccount;

    if (currentProvider === provider) {
      try {
        sessionStorage.setItem('ec_active_provider', 'demo');
      } catch {
        // ignore
      }
      setCurrentProvider('demo');
      currentProviderRef.current = 'demo';
    }

    showToast('Account Disconnected', `${provider} account unlinked.`, 'info');
  };

  // Count total selected emails
  const selectedEmailsCount = Array.from(selectedDomainNames).reduce((acc, d) => {
    return acc + (activeState.domains[d]?.count || 0);
  }, 0);

  // Initial trigger for Demo sandbox on first load so user immediately sees rich data ONLY if not on google
  const hasLoadedInitialDemo = useRef(false);
  useEffect(() => {
    const storedToken = typeof window !== 'undefined' ? sessionStorage.getItem('ec_google_access_token') : null;
    const storedProvider = typeof window !== 'undefined' ? sessionStorage.getItem('ec_active_provider') : null;
    if (storedToken || storedProvider === 'google') {
      return;
    }
    if (!hasLoadedInitialDemo.current && currentProvider === 'demo' && activeState.totalScanned === 0) {
      hasLoadedInitialDemo.current = true;
      scanBatch(null, queryFiltersRef.current.demo, 'demo');
    }
  }, [currentProvider, activeState.totalScanned, scanBatch]);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans">
      {/* Toast Alert */}
      {toastMessage && (
        <div role={toastMessage.type === 'error' ? 'alert' : 'status'} aria-live={toastMessage.type === 'error' ? 'assertive' : 'polite'} className="fixed top-5 right-5 left-5 sm:left-auto z-[60] max-w-sm p-4 rounded-2xl shadow-xl border bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 animate-in slide-in-from-top-4 flex items-start gap-3">
          {toastMessage.type === 'success' && <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />}
          {toastMessage.type === 'error' && <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />}
          {toastMessage.type === 'info' && <Sparkles className="w-5 h-5 text-indigo-500 shrink-0 mt-0.5" />}
          <div>
            <h4 className="text-xs font-bold text-slate-900 dark:text-white">{toastMessage.title}</h4>
            {toastMessage.subtitle && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{toastMessage.subtitle}</p>
            )}
          </div>
        </div>
      )}

      {/* App Header */}
      <Header
        currentProvider={currentProvider}
        onSelectProvider={(p) => {
          try {
            sessionStorage.setItem('ec_active_provider', p);
          } catch {
            // ignore
          }
          setCurrentProvider(p);
          currentProviderRef.current = p;
          setSelectedDomainNames(new Set());

          // Automatically scan if switching to connected Google or Demo with 0 scanned emails
          const googleToken = accountsRef.current.google.accessToken || getStoredToken();
          if (p === 'google' && googleToken && statesRef.current.google.totalScanned === 0 && !isScanningRef.current) {
            scanBatch(null, queryFiltersRef.current.google, 'google', googleToken);
          } else if (p === 'demo' && statesRef.current.demo.totalScanned === 0 && !isScanningRef.current) {
            scanBatch(null, queryFiltersRef.current.demo, 'demo');
          }
        }}
        accounts={accounts}
        onOpenConnectModal={() => setIsConnectModalOpen(true)}
        onDisconnectProvider={handleDisconnectProvider}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Unconnected Banner if provider is not connected */}
        {yahooUnavailable && (
          <div role="note" className="p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Yahoo Mail isn't available on this version of the site</h2>
              <p className="text-xs text-slate-700 dark:text-slate-300 mt-0.5">
                Yahoo connects over IMAP, which browsers can't do on their own, so it needs the Email Cleaner server. This copy of
                the site is running without it. Gmail, Outlook and the demo work normally.
              </p>
            </div>
          </div>
        )}

        {!activeAccount.isConnected && !yahooUnavailable && (
          <div className="p-5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/40 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                <Inbox className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Connect your {currentProvider === 'google' ? 'Gmail' : currentProvider === 'microsoft' ? 'Microsoft Outlook' : 'Yahoo'} inbox
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Link your account to scan emails in batches of 500, aggregate domain senders, and purge unwanted subscriptions.
                </p>
              </div>
            </div>
            <button
              onClick={() => setIsConnectModalOpen(true)}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-xs transition shrink-0"
            >
              Connect {currentProvider.toUpperCase()} Account
            </button>
          </div>
        )}

        {/* Progress & Batch Scanning Engine */}
        <ScanProgressHeader
          provider={currentProvider}
          accountEmail={activeAccount.email}
          accountName={activeAccount.name}
          totalScanned={activeState.totalScanned}
          totalDomainsCount={Object.keys(activeState.domains).length}
          totalCleanedCount={activeState.totalCleaned}
          reclaimedStorageMb={activeState.reclaimedStorageMb}
          pendingStorageMb={activeState.pendingStorageMb}
          currentCursor={activeState.cursor}
          batchNumber={activeState.batchNumber}
          isScanning={isScanning}
          isAutoScanning={isAutoScanning}
          onScanNextBatch={() => {
            const currentToken = currentProvider === 'google' ? (accountsRef.current.google.accessToken || getStoredToken()) : accountsRef.current[currentProvider].accessToken;
            scanBatch(undefined, undefined, currentProvider, currentToken || undefined);
          }}
          onToggleAutoScan={handleToggleAutoScan}
          onResetScan={handleResetScan}
          hasMoreBatches={activeState.hasMore}
          selectedDomainsCount={selectedDomainNames.size}
          selectedEmailsCount={selectedEmailsCount}
          onTriggerBulkDelete={handleTriggerBulkDelete}
          queryFilter={queryFilters[currentProvider]}
          onQueryFilterChange={handleQueryFilterChange}
          recentPreviews={recentPreviews[currentProvider] || []}
        />

        {/* Domain Aggregation Table */}
        <DomainTable
          domains={activeState.domains}
          totalScanned={activeState.totalScanned}
          selectedDomainNames={selectedDomainNames}
          onToggleSelect={handleToggleSelect}
          onSelectAll={handleSelectAll}
          onClearSelection={handleClearSelection}
          onDeselect={handleDeselect}
          onDeleteSingleDomain={handleDeleteSingleDomain}
          onOpenDetails={(domain, group) => setInspectDomain({ domain, group })}
          protectedDomains={activeState.protectedDomains}
          onToggleProtect={handleToggleProtect}
        />
      </main>

      {/* Confirmation Modal */}
      <ConfirmationModal
        isOpen={isConfirmModalOpen}
        onClose={() => setIsConfirmModalOpen(false)}
        onConfirm={executePurge}
        selectedDomains={domainsToPurge}
      />

      {/* Domain Details / Samples Modal */}
      <DomainDetailsModal
        isOpen={inspectDomain !== null}
        onClose={() => setInspectDomain(null)}
        domain={inspectDomain?.domain || ''}
        group={inspectDomain ? activeState.domains[inspectDomain.domain] || null : null}
        onDeleteDomain={handleDeleteSingleDomain}
        onToggleProtect={handleToggleProtect}
        isProtected={inspectDomain ? isDomainProtected(inspectDomain.domain, activeState.protectedDomains) : false}
      />

      {/* Connect Account Modal */}
      <ConnectModal
        isOpen={isConnectModalOpen}
        onClose={() => setIsConnectModalOpen(false)}
        provider={currentProvider}
        onConnectGoogle={handleConnectGoogle}
        onConnectMicrosoft={handleConnectMicrosoft}
        onConnectYahoo={handleConnectYahoo}
        imapAvailable={imapAvailable}
      />
    </div>
  );
}
