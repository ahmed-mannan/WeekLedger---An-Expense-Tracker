import { initializeApp, getApps, getApp, FirebaseOptions } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  User,
} from 'firebase/auth';

export const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/spreadsheets',
];

// Optional local fallback for AI Studio preview; production hosts like Vercel
// can set VITE_FIREBASE_* env vars and omit firebase-applet-config.json from Git.
const localConfigModules = import.meta.glob<{ default: FirebaseOptions }>(
  '../../firebase-applet-config.json',
  { eager: true }
);
const localConfig: Partial<FirebaseOptions> =
  Object.values(localConfigModules)[0]?.default ?? {};

const firebaseConfig: FirebaseOptions = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || localConfig.apiKey,
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || localConfig.authDomain,
  projectId:
    import.meta.env.VITE_FIREBASE_PROJECT_ID || localConfig.projectId,
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || localConfig.storageBucket,
  messagingSenderId:
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ||
    localConfig.messagingSenderId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID || localConfig.appId,
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

// Explicitly persist Firebase user session across browser reloads
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Ignore if running in restricted storage mode
});

function buildProvider(options?: {
  loginHint?: string | null;
  forceAccountSelect?: boolean;
}) {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {};
  if (options?.forceAccountSelect) {
    params.prompt = 'select_account';
  }
  if (options?.loginHint) {
    params.login_hint = options.loginHint;
  }
  if (Object.keys(params).length > 0) {
    provider.setCustomParameters(params);
  }
  return provider;
}

let isSigningIn = false;
// In-memory only: never persist OAuth access tokens to localStorage or sessionStorage.
let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;

// Google OAuth access tokens typically live 60 minutes; refresh proactively after 55m.
const TOKEN_TTL_MS = 55 * 60 * 1000;

function formatAuthError(err: unknown): Error {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';

  if (code === 'auth/popup-blocked') {
    return new Error(
      'Sign-in popup was blocked by your browser. Allow popups for this site and tap Retry Sync.'
    );
  }
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request'
  ) {
    return new Error(
      'Google Sign-In was closed before finishing. Tap Retry Sync to try again.'
    );
  }
  if (code === 'auth/network-request-failed') {
    return new Error(
      'Network connection failed while signing in. Check your signal and try again.'
    );
  }
  if (err instanceof Error) return err;
  return new Error('Google Sign-In could not be completed.');
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      const liveToken = getAccessToken();
      if (liveToken) {
        onAuthSuccess?.(user, liveToken);
      } else if (!isSigningIn) {
        clearAccessToken();
        onAuthFailure?.(user);
      }
    } else {
      clearAccessToken();
      onAuthFailure?.(null);
    }
  });
};

export const googleSignIn = async (options?: {
  loginHint?: string | null;
  forceAccountSelect?: boolean;
}): Promise<{
  user: User;
  accessToken: string;
} | null> => {
  try {
    isSigningIn = true;
    const provider = buildProvider(options);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to retrieve Google Workspace access token.');
    }
    cachedAccessToken = credential.accessToken;
    tokenExpiresAt = Date.now() + TOKEN_TTL_MS;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err) {
    throw formatAuthError(err);
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  if (!cachedAccessToken) return null;
  if (Date.now() >= tokenExpiresAt) {
    cachedAccessToken = null;
    tokenExpiresAt = 0;
    return null;
  }
  return cachedAccessToken;
};

export const clearAccessToken = () => {
  cachedAccessToken = null;
  tokenExpiresAt = 0;
};

export const logout = async () => {
  clearAccessToken();
  await auth.signOut();
};
