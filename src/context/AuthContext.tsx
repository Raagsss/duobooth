import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { collection, getDocs, limit, query } from 'firebase/firestore';
import { auth, db, googleProvider, isQuotaExceededError } from '../lib/firebase';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isAdmin: boolean;
  adminChecking: boolean;
  adminError: string | null;
  authBusy: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<User | null>;
  signInWithGoogleRedirect: () => Promise<void>;
  signOutUser: () => Promise<void>;
  recheckAdmin: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const SESSION_ADMIN_KEY = 'duobooth.adminCheck';
const SESSION_REDIRECT_KEY = 'duobooth.redirectPending';
const SESSION_ADMIN_TTL_MS = 30 * 60 * 1000; // UI display hint only; real writes are always enforced by Firestore rules

function markRedirectPending(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(SESSION_REDIRECT_KEY, String(Date.now()));
  } catch {
    // Ignore storage failures
  }
}

function consumeRedirectPending(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(SESSION_REDIRECT_KEY);
    if (!raw) return false;
    window.sessionStorage.removeItem(SESSION_REDIRECT_KEY);
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts < 10 * 60 * 1000;
  } catch {
    return false;
  }
}

function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function getUnauthorizedDomainMessage(): string {
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  const target = host ? `"${host}"` : 'this domain';
  return `Sign-in is not yet allowed for ${target}. Add it in Firebase Console → Authentication → Settings → Authorized domains.`;
}

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return '';
}

function readSessionAdminHint(uid: string): boolean | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_ADMIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { uid?: string; isAdmin?: boolean; at?: number };
    if (
      parsed.uid === uid &&
      typeof parsed.isAdmin === 'boolean' &&
      typeof parsed.at === 'number' &&
      Date.now() - parsed.at < SESSION_ADMIN_TTL_MS
    ) {
      return parsed.isAdmin;
    }
  } catch {
    // Ignore storage failures
  }
  return null;
}

function writeSessionAdminHint(uid: string, isAdmin: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      SESSION_ADMIN_KEY,
      JSON.stringify({ uid, isAdmin, at: Date.now() })
    );
  } catch {
    // Ignore storage failures
  }
}

function clearSessionAdminHint(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(SESSION_ADMIN_KEY);
  } catch {
    // Ignore storage failures
  }
}

const QUOTA_MSG =
  'Today’s free database read limit has been reached. Your sign-in worked — admin access will verify automatically once quota resets at midnight Pacific.';

async function verifyAdminAccess(
  targetUser: User
): Promise<{ isAdmin: boolean; error: string | null; cacheable: boolean }> {
  if (!targetUser.emailVerified) {
    return {
      isAdmin: false,
      error: 'Your Google email address is not verified yet.',
      cacheable: false,
    };
  }

  try {
    await targetUser.getIdToken(false);
  } catch (err) {
    const code = getErrorCode(err);
    return {
      isAdmin: false,
      error: `Could not verify your sign-in token${code ? ` (${code})` : ''}. Try signing out and back in.`,
      cacheable: false,
    };
  }

  // Single Firestore rule check (isAdmin() checks both bootstrapped admin and /admins/{uid})
  try {
    await getDocs(query(collection(db, 'admins'), limit(1)));
    return { isAdmin: true, error: null, cacheable: true };
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      return { isAdmin: false, error: QUOTA_MSG, cacheable: false };
    }

    const firstCode = getErrorCode(firstErr);

    if (firstCode === 'permission-denied') {
      try {
        await targetUser.getIdToken(true);
        await getDocs(query(collection(db, 'admins'), limit(1)));
        return { isAdmin: true, error: null, cacheable: true };
      } catch (retryErr) {
        if (isQuotaExceededError(retryErr)) {
          return { isAdmin: false, error: QUOTA_MSG, cacheable: false };
        }
        const retryCode = getErrorCode(retryErr);
        if (retryCode === 'permission-denied') {
          // Never cache false so a transient denial or later role grant never locks out the admin
          return { isAdmin: false, error: null, cacheable: false };
        }
        return {
          isAdmin: false,
          error: `Could not confirm admin access (${retryCode || 'unknown'}). Check your connection and retry.`,
          cacheable: false,
        };
      }
    }

    if (firstCode === 'unavailable' || firstCode === 'deadline-exceeded') {
      return {
        isAdmin: false,
        error: `Cloud database is temporarily unreachable (${firstCode}). Click Retry to check admin access.`,
        cacheable: false,
      };
    }

    return {
      isAdmin: false,
      error: `Could not verify admin access (${firstCode || 'error'}). Click Retry.`,
      cacheable: false,
    };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminChecking, setAdminChecking] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const inflightRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);
  const checkSeqRef = useRef(0);

  const runAdminCheck = useCallback(async (targetUser: User | null, force = false) => {
    if (!targetUser) {
      checkSeqRef.current += 1;
      clearSessionAdminHint();
      setIsAdmin(false);
      setAdminError(null);
      setAdminChecking(false);
      return;
    }

    if (!force) {
      // Only trust a positive UI hint; never lock a user out via a cached negative result
      const hint = readSessionAdminHint(targetUser.uid);
      if (hint === true) {
        setIsAdmin(true);
        setAdminError(null);
        setAdminChecking(false);
        return;
      }
      if (hint === false) {
        clearSessionAdminHint();
      }
      if (inflightRef.current && inflightRef.current.uid === targetUser.uid) {
        await inflightRef.current.promise;
        return;
      }
    } else {
      clearSessionAdminHint();
    }

    const seq = ++checkSeqRef.current;

    const work = (async () => {
      setAdminChecking(true);
      setAdminError(null);
      const result = await verifyAdminAccess(targetUser);
      if (seq !== checkSeqRef.current) return;
      if (result.cacheable && result.isAdmin) {
        writeSessionAdminHint(targetUser.uid, true);
      } else {
        clearSessionAdminHint();
      }
      setIsAdmin(result.isAdmin);
      setAdminError(result.error);
      setAdminChecking(false);
    })();

    inflightRef.current = { uid: targetUser.uid, promise: work };
    try {
      await work;
    } finally {
      if (inflightRef.current?.promise === work) {
        inflightRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    let active = true;

    const wasRedirectPending = consumeRedirectPending();

    void getRedirectResult(auth)
      .then(async (res) => {
        if (!active) return;
        if (res?.user) {
          setUser(res.user);
          setAuthError(null);
          await runAdminCheck(res.user, true);
          return;
        }
        if (wasRedirectPending && !auth.currentUser) {
          setAuthError(
            'Your browser blocked the cross-domain sign-in redirect session. Allow popups for this site in your browser address bar, then click Sign in with Google again.'
          );
        }
      })
      .catch((err) => {
        if (!active) return;
        const code = getErrorCode(err);
        if (code === 'auth/unauthorized-domain') {
          setAuthError(getUnauthorizedDomainMessage());
        } else if (code && code !== 'auth/null-user') {
          setAuthError(
            `Google sign-in could not be completed (${code}). Allow popups for this site and try again.`
          );
        }
      });

    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (!active) return;
      setUser(nextUser);
      await runAdminCheck(nextUser);
      if (active) setAuthReady(true);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [runAdminCheck]);

  const signInWithGoogle = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    clearSessionAdminHint();
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setUser(cred.user);
      await runAdminCheck(cred.user, true);
      setAuthReady(true);
      if (!cred.user.emailVerified) {
        setAuthError('Your Google email address needs to be verified before signing in.');
      }
      return cred.user;
    } catch (err) {
      const code = getErrorCode(err);
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return null;
      }
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this site';
        setAuthError(
          isEmbeddedFrame()
            ? `The sign-in popup couldn't open (${code}). Allow popups for this site, or open the app in its own tab to sign in.`
            : `The sign-in popup couldn't open (${code}) on "${host}". Refresh the page after allowing popups, disable any ad/popup-blocker extensions for this site, or try an Incognito window.`
        );
      } else if (code === 'auth/unauthorized-domain') {
        setAuthError(getUnauthorizedDomainMessage());
      } else if (code === 'auth/network-request-failed') {
        setAuthError('Network error while connecting to Google sign-in. Check your connection and try again.');
      } else if (code === 'auth/web-storage-unsupported' || code === 'auth/third-party-cookie-blocked') {
        setAuthError('Browser storage cookies are blocked for sign-in. Allow cookies or try a regular browser tab.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
      }
      return null;
    } finally {
      setAuthBusy(false);
    }
  }, [runAdminCheck]);

  const signInWithGoogleRedirect = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    clearSessionAdminHint();
    try {
      markRedirectPending();
      await signInWithRedirect(auth, googleProvider);
    } catch (redirectErr) {
      consumeRedirectPending();
      const redirectCode = getErrorCode(redirectErr);
      if (redirectCode === 'auth/unauthorized-domain') {
        setAuthError(getUnauthorizedDomainMessage());
      } else {
        const suffix = redirectCode ? ` (${redirectCode})` : '';
        setAuthError(
          `Redirect sign-in failed${suffix}. Allow popups for this site and use Sign in with Google instead.`
        );
      }
      setAuthBusy(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    setAdminError(null);
    clearSessionAdminHint();
    try {
      await signOut(auth);
      setUser(null);
      setIsAdmin(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-out failed.');
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const recheckAdmin = useCallback(async () => {
    clearSessionAdminHint();
    await runAdminCheck(auth.currentUser, true);
  }, [runAdminCheck]);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        isAdmin,
        adminChecking,
        adminError,
        authBusy,
        authError,
        signInWithGoogle,
        signInWithGoogleRedirect,
        signOutUser,
        recheckAdmin,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return ctx;
}
