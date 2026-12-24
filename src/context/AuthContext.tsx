import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
import { collection, doc, getDoc, getDocs, limit, query } from 'firebase/firestore';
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
  signOutUser: () => Promise<void>;
  recheckAdmin: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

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

async function verifyAdminAccess(
  targetUser: User
): Promise<{ isAdmin: boolean; error: string | null }> {
  if (!targetUser.emailVerified) {
    return {
      isAdmin: false,
      error: 'Your Google email address is not verified yet.',
    };
  }

  try {
    await targetUser.getIdToken(false);
  } catch (err) {
    const code = getErrorCode(err);
    return {
      isAdmin: false,
      error: `Could not verify your sign-in token${code ? ` (${code})` : ''}. Try signing out and back in.`,
    };
  }

  try {
    const snap = await getDoc(doc(db, 'admins', targetUser.uid));
    if (snap.exists()) {
      return { isAdmin: true, error: null };
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      return {
        isAdmin: false,
        error:
          'Today’s free database read limit has been reached. It resets automatically at midnight Pacific.',
      };
    }
  }

  // Only the verified admin passes the admins collection list rule (zero email exposure in client bundle)
  try {
    await getDocs(query(collection(db, 'admins'), limit(1)));
    return { isAdmin: true, error: null };
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      return {
        isAdmin: false,
        error:
          'Today’s free database read limit has been reached. It resets automatically at midnight Pacific.',
      };
    }

    const firstCode = getErrorCode(firstErr);

    if (firstCode === 'permission-denied') {
      try {
        await targetUser.getIdToken(true);
        await getDocs(query(collection(db, 'admins'), limit(1)));
        return { isAdmin: true, error: null };
      } catch (retryErr) {
        if (isQuotaExceededError(retryErr)) {
          return {
            isAdmin: false,
            error:
              'Today’s free database read limit has been reached. It resets automatically at midnight Pacific.',
          };
        }
        const retryCode = getErrorCode(retryErr);
        if (retryCode === 'permission-denied') {
          return { isAdmin: false, error: null };
        }
        return {
          isAdmin: false,
          error: `Could not confirm admin access (${retryCode || 'unknown'}). Check your connection and retry.`,
        };
      }
    }

    if (firstCode === 'unavailable' || firstCode === 'deadline-exceeded') {
      return {
        isAdmin: false,
        error: `Cloud database is temporarily unreachable (${firstCode}). Click Retry to check admin access.`,
      };
    }

    return {
      isAdmin: false,
      error: `Could not verify admin access (${firstCode || 'error'}). Click Retry.`,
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

  const runAdminCheck = useCallback(async (targetUser: User | null) => {
    if (!targetUser) {
      setIsAdmin(false);
      setAdminError(null);
      setAdminChecking(false);
      return;
    }

    setAdminChecking(true);
    setAdminError(null);
    const result = await verifyAdminAccess(targetUser);
    setIsAdmin(result.isAdmin);
    setAdminError(result.error);
    setAdminChecking(false);
  }, []);

  useEffect(() => {
    let active = true;

    void getRedirectResult(auth)
      .then(async (res) => {
        if (!active || !res?.user) return;
        setUser(res.user);
        setAuthError(null);
        await runAdminCheck(res.user);
      })
      .catch((err) => {
        if (!active) return;
        const code = getErrorCode(err);
        if (code === 'auth/unauthorized-domain') {
          setAuthError(getUnauthorizedDomainMessage());
        } else if (code && code !== 'auth/null-user') {
          setAuthError(`Google sign-in could not be completed (${code}). Allow popups for this site and try again.`);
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
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setUser(cred.user);
      await runAdminCheck(cred.user);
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
        if (!isEmbeddedFrame()) {
          try {
            await signInWithRedirect(auth, googleProvider);
            return null;
          } catch (redirectErr) {
            const redirectCode = getErrorCode(redirectErr);
            if (redirectCode === 'auth/unauthorized-domain') {
              setAuthError(getUnauthorizedDomainMessage());
            } else {
              const suffix = redirectCode ? ` (${redirectCode})` : '';
              setAuthError(
                `Your browser blocked the sign-in popup and redirect failed${suffix}. Allow popups for this site and try again.`
              );
            }
            return null;
          }
        }
        setAuthError(
          'Your browser blocked the sign-in popup. Allow popups for this site (or open the app in its own browser tab to sign in directly).'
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

  const signOutUser = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    setAdminError(null);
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
    await runAdminCheck(auth.currentUser);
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
