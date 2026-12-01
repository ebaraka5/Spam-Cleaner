import React, { useState, useEffect } from 'react';
import {
  X,
  ShieldCheck,
  Mail,
  Key,
  ExternalLink,
  AlertCircle,
  CheckCircle2,
  Copy,
  Check,
  Compass,
  ArrowRight,
  ShieldAlert
} from 'lucide-react';
import type { ProviderType } from '../types/provider.ts';
import { googleSignIn, googleSignInRedirect, setStoredToken } from '../services/firebaseAuth.ts';
import firebaseConfig from '../../firebase-applet-config.json';
import { useDialog } from '../utils/useDialog.ts';
import { ALLOWED_IMAP_HOSTS, DEFAULT_IMAP_HOST, IMAP_PORT } from '../shared/imapHosts.ts';
import { graphVerifyToken, normalizeGraphToken } from '../shared/graphApi.ts';
import { MS_MOCK_TOKEN } from '../services/adapters/MicrosoftGraphAdapter.ts';
import {
  isMicrosoftSignInConfigured,
  microsoftSignInPopup,
  microsoftSignInRedirect,
  describeMicrosoftSignInError,
} from '../services/microsoftAuth.ts';

interface ConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  provider: ProviderType;
  onConnectGoogle: (token: string, user: { email: string; name?: string }) => void;
  onConnectMicrosoft: (token: string, email: string, options?: { viaMicrosoftSignIn?: boolean; name?: string }) => void;
  onConnectYahoo: (creds: { user: string; pass: string; host?: string; port?: number }) => void;
  /** False when the site runs without its Node server (static hosting): IMAP can't work. */
  imapAvailable?: boolean | null;
}

export const ConnectModal: React.FC<ConnectModalProps> = ({
  isOpen,
  onClose,
  provider,
  onConnectGoogle,
  onConnectMicrosoft,
  onConnectYahoo,
  imapAvailable,
}) => {
  const [activeTab, setActiveTab] = useState<'google' | 'microsoft' | 'yahoo'>('google');
  const [loading, setLoading] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);

  // Manual Google Token state
  const [googleTokenManual, setGoogleTokenManual] = useState('');
  const [showManualGoogleToken, setShowManualGoogleToken] = useState(false);

  // Microsoft state
  const msSignInAvailable = isMicrosoftSignInConfigured();
  const [showMsTokenForm, setShowMsTokenForm] = useState(!msSignInAvailable);
  const [msToken, setMsToken] = useState('');
  const [msEmail, setMsEmail] = useState('');

  // Yahoo state
  const [yahooUser, setYahooUser] = useState('');
  const [yahooPass, setYahooPass] = useState('');
  const [customHost, setCustomHost] = useState(DEFAULT_IMAP_HOST);
  const [showAdvancedImap, setShowAdvancedImap] = useState(false);

  useEffect(() => {
    if (provider === 'microsoft') setActiveTab('microsoft');
    else if (provider === 'yahoo') setActiveTab('yahoo');
    else setActiveTab('google');
  }, [provider, isOpen]);

  // Don't show a stale error from a previous attempt, and never keep a password around.
  useEffect(() => {
    if (isOpen) {
      setError(null);
      setLoading(false);
    } else {
      setYahooPass('');
      setGoogleTokenManual('');
      setMsToken('');
    }
  }, [isOpen]);

  const dialogProps = useDialog(isOpen, onClose, { canClose: !redirecting, labelledBy: 'connect-title' });

  if (!isOpen) return null;

  const currentHostname = typeof window !== 'undefined' ? window.location.hostname : '';
  const firebaseSettingsUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;

  const handleCopyHostname = () => {
    if (!currentHostname) return;
    navigator.clipboard.writeText(currentHostname);
    setCopiedDomain(true);
    setTimeout(() => setCopiedDomain(false), 2500);
  };

  const handleGoogleConnect = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await googleSignIn();
      if (res) {
        onConnectGoogle(res.accessToken, {
          email: res.user.email || 'Google User',
          name: res.user.displayName || undefined,
        });
        onClose();
      }
    } catch (err: unknown) {
      const errorObj = err as { code?: string; message?: string };
      console.error('Google Sign-in failed:', errorObj);
      if (errorObj.code === 'auth/unauthorized-domain' || (errorObj.message && errorObj.message.includes('unauthorized-domain'))) {
        setError(`auth/unauthorized-domain: This hosting domain (${currentHostname || 'your hosting domain'}) has not been authorized in Firebase Authentication.`);
      } else if (errorObj.code === 'auth/popup-closed-by-user' || (errorObj.message && errorObj.message.includes('popup-closed-by-user'))) {
        setError(`auth/popup-closed-by-user: The sign-in popup was automatically closed or blocked by your browser before authentication finished.`);
      } else {
        setError(errorObj.message || 'Failed to authenticate with Google.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleRedirectConnect = async () => {
    setRedirecting(true);
    setError(null);
    try {
      try {
        sessionStorage.setItem('ec_active_provider', 'google');
      } catch {}
      await googleSignInRedirect();
    } catch (err: unknown) {
      const errorObj = err as { message?: string };
      setError(errorObj.message || 'Failed to initiate redirect sign-in.');
      setRedirecting(false);
    }
  };

  const handleManualGoogleConnect = (e: React.FormEvent) => {
    e.preventDefault();
    if (!googleTokenManual.trim()) {
      setError('Please provide a valid Google OAuth Access Token.');
      return;
    }
    const token = googleTokenManual.trim();
    setStoredToken(token);
    try {
      sessionStorage.setItem('ec_active_provider', 'google');
    } catch {}
    onConnectGoogle(token, { email: 'Connected Google Account' });
    onClose();
  };

  const handleMicrosoftSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      const session = await microsoftSignInPopup();
      if (session) {
        onConnectMicrosoft(session.accessToken, session.email, { viaMicrosoftSignIn: true, name: session.name });
        onClose();
      }
    } catch (err) {
      setError(describeMicrosoftSignInError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleMicrosoftRedirectSignIn = async () => {
    setRedirecting(true);
    setError(null);
    try {
      try {
        sessionStorage.setItem('ec_active_provider', 'microsoft');
      } catch {}
      await microsoftSignInRedirect();
    } catch (err) {
      setError(describeMicrosoftSignInError(err));
      setRedirecting(false);
    }
  };

  const handleMicrosoftConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = normalizeGraphToken(msToken);
    if (!token) {
      setError('Please paste your Microsoft Graph access token.');
      return;
    }
    if (token === MS_MOCK_TOKEN) {
      onConnectMicrosoft(token, msEmail.trim() || 'Outlook User');
      onClose();
      return;
    }

    // Check the token with Microsoft first, so a bad paste gets a specific explanation
    // here instead of a generic failure after the dialog closes.
    setLoading(true);
    setError(null);
    try {
      const { email } = await graphVerifyToken(token);
      onConnectMicrosoft(token, email);
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof TypeError
          ? "Couldn't reach Microsoft. Check your internet connection (or a browser extension blocking graph.microsoft.com) and try again."
          : (err as Error).message || 'Microsoft rejected this token.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleYahooConnect = (e: React.FormEvent) => {
    e.preventDefault();
    if (!yahooUser.trim() || !yahooPass.trim()) {
      setError('Please provide your email address and App Password.');
      return;
    }
    onConnectYahoo({
      user: yahooUser.trim(),
      // App passwords are often shown in groups ("abcd efgh ..."); the spaces aren't part of it.
      pass: yahooPass.replace(/\s+/g, ''),
      host: customHost,
      port: IMAP_PORT,
    });
    onClose();
  };

  const isUnauthorizedDomain = error && error.includes('unauthorized-domain');
  const isPopupClosedByUser = error && error.includes('popup-closed-by-user');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
      <div {...dialogProps} className="relative w-full max-w-lg max-h-[calc(100vh-2rem)] overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 focus:outline-none">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
              <Mail className="w-5 h-5" />
            </div>
            <div>
              <h2 id="connect-title" className="text-lg font-semibold text-slate-900 dark:text-white">
                Connect Email Account
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose a provider to analyze inboxes in 500-batch increments
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Provider Tabs Inside Modal */}
        <div className="px-6 pt-3 flex items-center gap-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/30 dark:bg-slate-800/20">
          <button
            type="button"
            onClick={() => setActiveTab('google')}
            className={`pb-2.5 px-3 text-xs font-semibold border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'google'
                ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 48 48">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
            <span>Google Gmail</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('microsoft')}
            className={`pb-2.5 px-3 text-xs font-semibold border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'microsoft'
                ? 'border-sky-600 text-sky-700 dark:border-sky-400 dark:text-sky-400'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <div className="w-3.5 h-3.5 rounded-xs bg-sky-600 text-white font-bold text-[9px] flex items-center justify-center">
              M
            </div>
            <span>Microsoft Outlook</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('yahoo')}
            className={`pb-2.5 px-3 text-xs font-semibold border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'yahoo'
                ? 'border-purple-600 text-purple-600 dark:border-purple-400 dark:text-purple-400'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <div className="w-3.5 h-3.5 rounded-xs bg-purple-600 text-white font-bold text-[9px] flex items-center justify-center">
              Y!
            </div>
            <span>Yahoo (IMAP)</span>
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          {error && (
            <div className="mb-4 space-y-3">
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900/60 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words font-medium">{error}</span>
              </div>

              {/* Special Guided Resolution for popup-closed-by-user */}
              {isPopupClosedByUser && (
                <div className="p-4 rounded-xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-900/60 text-xs text-sky-950 dark:text-sky-200 space-y-3">
                  <div className="flex items-center gap-2 font-semibold text-sky-950 dark:text-sky-100">
                    <ShieldAlert className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                    <span>Why did this happen even if you didn't close it?</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-sky-900 dark:text-sky-300">
                    Modern browsers (Chrome third-party cookie partitioning, Safari ITP, Brave Shields, or popup blockers) block cross-domain authentication popups and terminate the connection before Google can pass the token back.
                  </p>

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={handleGoogleRedirectConnect}
                      disabled={redirecting}
                      className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold text-xs shadow-sm transition cursor-pointer"
                    >
                      <Compass className="w-4 h-4" />
                      <span>{redirecting ? 'Redirecting to Google...' : 'Sign In using Full-Page Redirect (Guaranteed)'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <p className="text-[10px] text-center text-sky-700 dark:text-sky-400 mt-1.5">
                      Redirect mode bypasses all popup blockers and cross-origin restrictions.
                    </p>
                  </div>
                </div>
              )}

              {/* Special Guided Resolution for auth/unauthorized-domain */}
              {isUnauthorizedDomain && (
                <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200 space-y-3">
                  <div className="flex items-center gap-2 font-semibold text-amber-950 dark:text-amber-100">
                    <span>How to fix in 1 minute:</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                    Firebase blocks OAuth popups on any domain not explicitly added to its authorized domains list.
                  </p>

                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-semibold text-amber-950 dark:text-amber-100">
                      Step 1: Copy your current domain
                    </label>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-amber-100/70 dark:bg-amber-900/50 font-mono text-xs select-all text-amber-950 dark:text-amber-100">
                        {currentHostname || 'your-site.onrender.com'}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopyHostname}
                        className="px-3 py-1.5 rounded-lg bg-amber-200 hover:bg-amber-300 dark:bg-amber-800 dark:hover:bg-amber-700 text-amber-950 dark:text-amber-100 text-xs font-medium flex items-center gap-1 transition cursor-pointer"
                      >
                        {copiedDomain ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedDomain ? 'Copied!' : 'Copy'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1 text-[11px]">
                    <span className="font-semibold block text-amber-950 dark:text-amber-100">
                      Step 2: Add it to Firebase Authorized Domains
                    </span>
                    <ol className="list-decimal list-inside space-y-1 text-amber-800 dark:text-amber-300">
                      <li>Open Firebase Authentication Settings using the link below.</li>
                      <li>Scroll down to the <strong>Authorized domains</strong> section.</li>
                      <li>Click <strong>Add domain</strong> and paste your domain (e.g. <code>{currentHostname || 'your-site.onrender.com'}</code>).</li>
                      <li>Click <strong>Save</strong> and try signing in again!</li>
                    </ol>
                  </div>

                  <a
                    href={firebaseSettingsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 w-full py-2 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs shadow-xs transition"
                  >
                    <span>Open Firebase Authorized Domains Console</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}
            </div>
          )}

          {/* GOOGLE PROVIDER */}
          {activeTab === 'google' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-blue-50/60 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/40 text-xs text-slate-600 dark:text-slate-300 space-y-2">
                <div className="flex items-center gap-2 font-medium text-blue-900 dark:text-blue-300">
                  <ShieldCheck className="w-4 h-4 text-blue-600" />
                  <span>Google Workspace Security Notice</span>
                </div>
                <p>
                  Connecting allows Email Cleaner to scan your messages in increments of 500 to identify top sender domains and move unwanted emails to trash with your explicit confirmation.
                </p>
              </div>

              <div className="pt-2 space-y-2.5">
                {/* Method 1: Standard Popup */}
                <button
                  type="button"
                  onClick={handleGoogleConnect}
                  disabled={loading || redirecting}
                  className="w-full flex items-center justify-center gap-3 px-4 py-3 border border-slate-300 dark:border-slate-700 rounded-xl shadow-xs bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-750 transition text-sm font-medium text-slate-700 dark:text-slate-200 disabled:opacity-60 cursor-pointer"
                >
                  <svg className="w-5 h-5 shrink-0" viewBox="0 0 48 48">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                  <span>{loading ? 'Opening Google Sign-in...' : 'Sign in with Google (Popup)'}</span>
                </button>

                {/* Method 2: Redirect Fallback */}
                <div className="text-center">
                  <span className="text-[11px] text-slate-400">or if popups are blocked on your browser:</span>
                </div>

                <button
                  type="button"
                  onClick={handleGoogleRedirectConnect}
                  disabled={loading || redirecting}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 text-xs font-semibold transition cursor-pointer disabled:opacity-60"
                >
                  <Compass className="w-3.5 h-3.5" />
                  <span>{redirecting ? 'Redirecting to Google...' : 'Sign in with Full-Page Redirect'}</span>
                </button>

                {/* Option 3: Manual Google Access Token */}
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => setShowManualGoogleToken(!showManualGoogleToken)}
                    className="text-xs text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 font-medium cursor-pointer"
                  >
                    {showManualGoogleToken ? '− Hide Manual OAuth Token Entry' : '+ Or Enter Google Access Token Manually'}
                  </button>
                </div>

                {showManualGoogleToken && (
                  <form onSubmit={handleManualGoogleConnect} className="space-y-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Google OAuth 2.0 Access Token
                      </label>
                      <a
                        href="https://developers.google.com/oauthplayground/#step1&scopes=https%3A%2F%2Fmail.google.com%2F"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline font-semibold text-[11px]"
                      >
                        <span>OAuth Playground</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    <div>
                      <textarea
                        rows={2}
                        required
                        placeholder="ya29.a0AfH6SM..."
                        value={googleTokenManual}
                        onChange={(e) => setGoogleTokenManual(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                        Paste an access token starting with <code>ya29.</code> (e.g., from OAuth Playground with Gmail API v1).
                      </p>
                    </div>
                    <button
                      type="submit"
                      className="w-full py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs transition cursor-pointer"
                    >
                      Connect with Token
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}

          {/* MICROSOFT PROVIDER */}
          {activeTab === 'microsoft' && (
            <div className="space-y-4">
              {msSignInAvailable ? (
                <div className="space-y-3">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Works with Outlook.com, Hotmail, Live and Microsoft 365 work or school accounts. You'll be asked to
                    let Email Cleaner read and manage your mail.
                  </p>
                  <button
                    type="button"
                    onClick={handleMicrosoftSignIn}
                    disabled={loading || redirecting}
                    className="w-full flex items-center justify-center gap-3 py-2.5 px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-900 dark:text-white font-semibold text-sm transition shadow-sm cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                  >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 21 21" aria-hidden="true">
                      <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                      <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                      <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
                    </svg>
                    <span>{loading ? 'Waiting for Microsoft...' : 'Sign in with Microsoft'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleMicrosoftRedirectSignIn}
                    disabled={loading || redirecting}
                    className="w-full text-xs text-sky-700 dark:text-sky-400 hover:underline cursor-pointer disabled:opacity-60"
                  >
                    {redirecting ? 'Redirecting to Microsoft...' : 'Pop-up blocked? Sign in with a full-page redirect instead'}
                  </button>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200">
                  <strong>"Sign in with Microsoft" isn't set up on this site yet.</strong> Until it is, you can connect by
                  pasting an access token below. (Site owner: see <code>docs/microsoft-sign-in-setup.md</code>.)
                </div>
              )}

              {msSignInAvailable && (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => setShowMsTokenForm(!showMsTokenForm)}
                    className="text-xs text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 font-medium cursor-pointer"
                  >
                    {showMsTokenForm ? '− Hide manual access token entry' : '+ Advanced: paste an access token instead'}
                  </button>
                </div>
              )}

              {showMsTokenForm && (
            <form onSubmit={handleMicrosoftConnect} className="space-y-4">
              <div className="p-3.5 rounded-xl bg-sky-50 dark:bg-sky-950/40 border border-sky-100 dark:border-sky-900/40 text-xs text-sky-800 dark:text-sky-300 space-y-2">
                <div className="font-semibold flex items-center justify-between">
                  <span>How to get an Access Token in 30 seconds:</span>
                  <a
                    href="https://developer.microsoft.com/en-us/graph/graph-explorer"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 hover:underline font-semibold"
                  >
                    <span>Open Graph Explorer</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <ol className="list-decimal list-inside space-y-1 text-[11px] text-sky-900 dark:text-sky-200">
                  <li>Click <strong>Open Graph Explorer</strong> above and sign in with your Outlook / Microsoft account (top right).</li>
                  <li>
                    Click <strong>Modify permissions</strong> (under the query bar), find <strong>Mail.ReadWrite</strong> and click{' '}
                    <strong>Consent</strong>. Without this the token can't read or clean your mail.
                  </li>
                  <li>Open the <strong>Access token</strong> tab, copy the whole token and paste it below.</li>
                </ol>
                <p className="text-[11px] text-sky-900 dark:text-sky-200">
                  This is <strong>not your Microsoft password</strong>. Tokens expire after about an hour; get a fresh one if
                  you're told it expired.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Account Email (Optional, filled in automatically)
                </label>
                <input
                  type="email"
                  placeholder="user@outlook.com or user@company.com"
                  value={msEmail}
                  onChange={(e) => setMsEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Microsoft Graph Access Token <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder="Paste the token from Graph Explorer (starts with eyJ... or EwB...)"
                  value={msToken}
                  onChange={(e) => setMsToken(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-xs font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMsEmail('demo.user@outlook.com');
                    setMsToken('mock_ms_graph_token_demo_mode');
                  }}
                  className="text-xs text-sky-600 dark:text-sky-400 hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Key className="w-3.5 h-3.5" />
                  Fill Demo Microsoft Token
                </button>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-medium text-sm transition shadow-sm cursor-pointer disabled:opacity-60 disabled:cursor-wait"
              >
                {loading ? 'Checking token with Microsoft...' : 'Connect Microsoft Inbox'}
              </button>
            </form>
              )}
            </div>
          )}

          {/* YAHOO / IMAP PROVIDER */}
          {activeTab === 'yahoo' && imapAvailable === false && (
            <div role="note" className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200 space-y-2">
              <p className="font-semibold">Yahoo Mail isn't available on this version of the site.</p>
              <p>
                Yahoo connects over IMAP, which needs the Email Cleaner server, and this copy of the site is running without
                it. Nothing you type here would be sent anywhere, so the form is hidden. Gmail and Outlook work normally.
              </p>
            </div>
          )}

          {activeTab === 'yahoo' && imapAvailable !== false && (
            <form onSubmit={handleYahooConnect} className="space-y-4">
              <div className="p-3.5 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-100 dark:border-purple-900/40 text-xs text-purple-800 dark:text-purple-300 space-y-1.5">
                <p className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-purple-600" />
                  Requires Yahoo App Password
                </p>
                <p>
                  Yahoo accounts require an <strong>App Password</strong> (not your regular login password). Generate one in{' '}
                  <a
                    href="https://login.yahoo.com/account/security"
                    target="_blank"
                    rel="noreferrer"
                    className="underline inline-flex items-center gap-0.5 text-purple-900 dark:text-purple-200"
                  >
                    Yahoo Account Security <ExternalLink className="w-3 h-3" />
                  </a>.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Yahoo / IMAP Email Address <span className="text-rose-500">*</span>
                </label>
                <input
                  type="email"
                  required
                  placeholder="yourname@yahoo.com"
                  value={yahooUser}
                  onChange={(e) => setYahooUser(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Yahoo 16-character App Password <span className="text-rose-500">*</span>
                </label>
                <input
                  type="password"
                  required
                  placeholder="xxxx xxxx xxxx xxxx"
                  value={yahooPass}
                  onChange={(e) => setYahooPass(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm font-mono rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvancedImap(!showAdvancedImap)}
                  className="text-xs text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 font-medium cursor-pointer"
                >
                  {showAdvancedImap ? '− Hide IMAP Server Settings' : '+ Custom IMAP Server Settings'}
                </button>
              </div>

              {showAdvancedImap && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">
                  <label htmlFor="imap-host" className="block text-slate-600 dark:text-slate-400">IMAP Provider</label>
                  <select
                    id="imap-host"
                    value={customHost}
                    onChange={(e) => setCustomHost(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  >
                    {ALLOWED_IMAP_HOSTS.map((h) => (
                      <option key={h.host} value={h.host}>
                        {h.label} ({h.host})
                      </option>
                    ))}
                  </select>
                  <p className="text-slate-500 dark:text-slate-400">Secure IMAP (TLS, port {IMAP_PORT}). Most providers require an app password.</p>
                </div>
              )}

              <button
                type="submit"
                className="w-full py-2.5 px-4 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-medium text-sm transition shadow-sm cursor-pointer"
              >
                Connect Yahoo Mailbox
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
