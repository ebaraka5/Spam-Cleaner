// Types only: the library itself is loaded on demand (see getClient) to keep the main bundle small.
import type { PublicClientApplication, AccountInfo, AuthenticationResult } from '@azure/msal-browser';
import msConfig from '../../microsoft-auth-config.json';

/**
 * "Sign in with Microsoft" using Microsoft's own library (MSAL), independent of
 * Firebase so it never interferes with the Google sign-in.
 *
 * The Application (client) ID comes from the VITE_MICROSOFT_CLIENT_ID build
 * variable, or from microsoft-auth-config.json. It is a public identifier, not a
 * secret. See docs/microsoft-sign-in-setup.md.
 */
export const MICROSOFT_CLIENT_ID: string =
  (import.meta.env?.VITE_MICROSOFT_CLIENT_ID as string | undefined)?.trim() || msConfig.clientId?.trim() || '';

export const isMicrosoftSignInConfigured = () => /^[0-9a-f-]{36}$/i.test(MICROSOFT_CLIENT_ID);

/** Delegated Microsoft Graph permissions: profile + read/move/delete mail. */
const SCOPES = ['User.Read', 'Mail.ReadWrite'];

/** The small page that relays Microsoft's response back to the app (must be registered in Azure). */
export const microsoftRedirectUri = () =>
  `${typeof window !== 'undefined' ? window.location.origin : 'https://YOUR-SITE'}/auth-redirect.html`;

let clientPromise: Promise<PublicClientApplication> | null = null;

function getClient(): Promise<PublicClientApplication> {
  if (!isMicrosoftSignInConfigured()) {
    return Promise.reject(new Error('Microsoft sign-in is not set up for this site yet.'));
  }
  if (!clientPromise) {
    clientPromise = (async () => {
      const { PublicClientApplication } = await import('@azure/msal-browser');
      const client = new PublicClientApplication({
        auth: {
          clientId: MICROSOFT_CLIENT_ID,
          // "common" accepts personal (Outlook.com/Hotmail/Live) and work/school accounts.
          authority: 'https://login.microsoftonline.com/common',
          redirectUri: microsoftRedirectUri(),
        },
        // Like the Google token: kept for this tab only, gone when it closes.
        cache: { cacheLocation: 'sessionStorage' },
      });
      await client.initialize();
      return client;
    })().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

export interface MicrosoftSession {
  accessToken: string;
  email: string;
  name?: string;
}

const toSession = (result: AuthenticationResult): MicrosoftSession => ({
  accessToken: result.accessToken,
  email: result.account?.username || 'Outlook User',
  name: result.account?.name || undefined,
});

async function tokenFor(client: PublicClientApplication, account: AccountInfo): Promise<AuthenticationResult> {
  client.setActiveAccount(account);
  return client.acquireTokenSilent({ scopes: SCOPES, account });
}

/** Pop-up sign-in. Returns null if the user closed the window. */
export async function microsoftSignInPopup(): Promise<MicrosoftSession | null> {
  const client = await getClient();
  try {
    const login = await client.loginPopup({ scopes: SCOPES, prompt: 'select_account' });
    return toSession(login.accessToken ? login : await tokenFor(client, login.account));
  } catch (err) {
    if ((err as { errorCode?: string })?.errorCode === 'user_cancelled') return null;
    throw err;
  }
}

/** Full-page redirect sign-in, for browsers that block pop-ups. */
export async function microsoftSignInRedirect(): Promise<void> {
  const client = await getClient();
  await client.loginRedirect({ scopes: SCOPES, prompt: 'select_account' });
}

/**
 * Call once on page load: completes a redirect sign-in (fresh = true) or restores
 * a session from earlier in this tab (fresh = false). Null when signed out.
 */
export async function restoreMicrosoftSession(): Promise<{ session: MicrosoftSession; fresh: boolean } | null> {
  if (!isMicrosoftSignInConfigured()) return null;
  const client = await getClient();
  const redirectResult = await client.handleRedirectPromise();
  if (redirectResult?.account) {
    const result = redirectResult.accessToken ? redirectResult : await tokenFor(client, redirectResult.account);
    return { session: toSession(result), fresh: true };
  }
  const account = client.getActiveAccount() || client.getAllAccounts()[0];
  if (!account) return null;
  try {
    return { session: toSession(await tokenFor(client, account)), fresh: false };
  } catch {
    return null;
  }
}

/**
 * A valid access token for the signed-in account. MSAL renews it silently when it
 * is close to expiring, so scans and deletes don't fail after an hour.
 * Returns null when the user has to sign in again.
 */
export async function getMicrosoftAccessToken(): Promise<string | null> {
  if (!isMicrosoftSignInConfigured()) return null;
  const client = await getClient();
  const account = client.getActiveAccount() || client.getAllAccounts()[0];
  if (!account) return null;
  try {
    return (await tokenFor(client, account)).accessToken;
  } catch (err) {
    if ((err as { name?: string })?.name === 'InteractionRequiredAuthError') return null;
    throw err;
  }
}

/** Forget the Microsoft session in this app (doesn't sign the user out of Microsoft elsewhere). */
export async function microsoftSignOut(): Promise<void> {
  if (!isMicrosoftSignInConfigured() || !clientPromise) return;
  const client = await getClient();
  client.setActiveAccount(null);
  await client.clearCache();
}

/** Plain-language explanation for the errors people actually hit while setting this up or signing in. */
export function describeMicrosoftSignInError(err: unknown): string {
  const code = (err as { errorCode?: string })?.errorCode || '';
  const text = `${code} ${(err as Error)?.message || ''}`;
  const origin = typeof window !== 'undefined' ? window.location.origin : 'this site';

  if (code === 'popup_window_error' || code === 'empty_window_error' || code === 'block_nested_popups') {
    return 'Your browser blocked the Microsoft sign-in window. Allow pop-ups for this site, or use "Sign in with a full-page redirect" below.';
  }
  if (code === 'interaction_in_progress') {
    return 'A Microsoft sign-in is already in progress in another window. Finish or close it, then try again.';
  }
  if (code === 'timed_out' || code === 'monitor_window_timeout') {
    return 'The Microsoft sign-in window took too long to respond. Please try again.';
  }
  if (/AADSTS70002|AADSTS7000218|client_secret|client_assertion/i.test(text)) {
    return `Your Azure app has this site's address registered as a "Web" platform, which expects a server password (client secret). In the Azure portal, under Authentication, remove the address from "Web" and add ${microsoftRedirectUri()} under "Single-page application" instead (see the setup guide).`;
  }
  if (/AADSTS50011|redirect_uri|redirect URI/i.test(text)) {
    return `This site's address isn't registered in your Azure app yet. In the Azure portal, add ${microsoftRedirectUri()} as a "Single-page application" redirect URI (see the setup guide).`;
  }
  if (/AADSTS700016|AADSTS700054|unauthorized_client|not found in the directory/i.test(text)) {
    return 'Microsoft doesn\'t recognise this app for your type of account. In the Azure app registration, "Supported account types" must include personal Microsoft accounts and any organization (see the setup guide).';
  }
  if (/AADSTS65001|AADSTS90094|AADSTS90008|admin.*(consent|approval)|needs permission to access resources/i.test(text)) {
    return 'Your work or school account needs an administrator to approve this app before you can use it. Ask your IT admin, or try a personal Microsoft account.';
  }
  if (/AADSTS50020|AADSTS50034|does not exist in tenant/i.test(text)) {
    return 'That Microsoft account can\'t sign in to this app. Check that the account exists and that the app accepts personal and work accounts.';
  }
  if (/AADSTS65004|consent_required|declined/i.test(text)) {
    return 'Sign-in was cancelled at the permission screen. Email Cleaner needs permission to read and manage your mail to work.';
  }
  if (err instanceof TypeError || /network|fetch/i.test(text)) {
    return "Couldn't reach Microsoft. Check your internet connection and try again.";
  }
  return (err as Error)?.message || 'Microsoft sign-in failed. Please try again.';
}
