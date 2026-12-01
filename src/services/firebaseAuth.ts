import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
  signOut
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
export const auth = getAuth(app);

const provider = new GoogleAuthProvider();
// Full mailbox access is the only Gmail scope that allows permanent deletion
// (messages.batchDelete). It also covers reading metadata and moving to Trash.
provider.addScope('https://mail.google.com/');
provider.setCustomParameters({ prompt: 'consent select_account', access_type: 'offline' });

const TOKEN_KEY = 'ec_google_access_token';
const EMAIL_KEY = 'ec_google_user_email';

// The access token is kept in sessionStorage only: it survives a page refresh in
// this tab but is not left behind in long-lived storage. Remove copies that older
// versions of the app saved to localStorage.
let cachedAccessToken: string | null = null;
try {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(EMAIL_KEY);
  localStorage.removeItem('ec_active_provider');
  cachedAccessToken = sessionStorage.getItem(TOKEN_KEY);
} catch {
  // ignore
}

export const getStoredToken = (): string | null => {
  if (cachedAccessToken) return cachedAccessToken;
  try {
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (token) {
      cachedAccessToken = token;
      return token;
    }
  } catch {
    // ignore
  }
  return null;
};

export const setStoredToken = (token: string | null) => {
  cachedAccessToken = token;
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_KEY, token);
    } else {
      sessionStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
};

export const getStoredEmail = (): string | null => {
  try {
    return sessionStorage.getItem(EMAIL_KEY);
  } catch {
    return null;
  }
};

export const setStoredEmail = (email: string | null) => {
  try {
    if (email) {
      sessionStorage.setItem(EMAIL_KEY, email);
    } else {
      sessionStorage.removeItem(EMAIL_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
};

let isSigningIn = false;
let isCheckingRedirect = true;

/**
 * onAuthSuccess's third argument is true only for a sign-in the user just completed
 * (returning from the redirect flow); it is false when an existing session is restored.
 */
export const initAuth = (
  onAuthSuccess?: (user: User, token: string, isFreshSignIn: boolean) => void,
  onAuthFailure?: () => void,
  onRedirectError?: (message: string) => void
) => {
  isCheckingRedirect = true;

  let hasHandledRedirect = false;

  // Check if returning from a signInWithRedirect flow
  getRedirectResult(auth)
    .then((result) => {
      if (result) {
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (credential?.accessToken) {
          hasHandledRedirect = true;
          cachedAccessToken = credential.accessToken;
          setStoredToken(credential.accessToken);
          if (result.user.email) setStoredEmail(result.user.email);
          if (onAuthSuccess) onAuthSuccess(result.user, cachedAccessToken, true);
        }
      }
    })
    .catch((err) => {
      console.warn('Redirect result check notice:', err);
      const code = (err as { code?: string })?.code;
      if (onRedirectError && code && code !== 'auth/no-auth-event') {
        onRedirectError(
          code === 'auth/unauthorized-domain'
            ? 'This site\'s domain is not authorized in Firebase Authentication.'
            : (err as Error).message || 'Google sign-in did not complete.'
        );
      }
    })
    .finally(() => {
      isCheckingRedirect = false;
      if (!hasHandledRedirect) {
        const currentUser = auth.currentUser;
        const token = cachedAccessToken || getStoredToken();
        if (currentUser && token) {
          if (onAuthSuccess) onAuthSuccess(currentUser, token, false);
        } else if (!currentUser && !token) {
          if (onAuthFailure) onAuthFailure();
        }
      }
    });

  return onAuthStateChanged(auth, async (user: User | null) => {
    if (isCheckingRedirect || isSigningIn) {
      // Do not process auth state while getRedirectResult or a popup sign-in is in flight:
      // the cached token at that moment is the old one, and the sign-in flow itself
      // hands the new token to the app.
      return;
    }

    if (user) {
      const token = cachedAccessToken || getStoredToken();
      if (token) {
        cachedAccessToken = token;
        if (onAuthSuccess) onAuthSuccess(user, token, false);
      }
    } else {
      const token = cachedAccessToken || getStoredToken();
      if (!token && onAuthFailure) {
        onAuthFailure();
      }
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to get access token from Google sign in');
    }

    cachedAccessToken = credential.accessToken;
    setStoredToken(cachedAccessToken);
    if (result.user.email) setStoredEmail(result.user.email);
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error) {
    console.error('Google Sign In error:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const googleSignInRedirect = async (): Promise<void> => {
  isSigningIn = true;
  await signInWithRedirect(auth, provider);
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken || getStoredToken();
};

export const logout = async () => {
  await signOut(auth);
  cachedAccessToken = null;
  setStoredToken(null);
  setStoredEmail(null);
};
