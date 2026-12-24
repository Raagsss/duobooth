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
import { auth, db, googleProvider } from '../lib/firebase';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isAdmin: boolean;
  authBusy: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<User | null>;
  signOutUser: () => Promise<void>;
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

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    // Finish any Google redirect sign-in that ran as a popup-blocker fallback
    void getRedirectResult(auth)
      .then((res) => {
        if (res?.user) {
          setUser(res.user);
          setAuthError(null);
          if (!res.user.emailVerified) {
            setAuthError('Your Google email address needs to be verified before signing in.');
          }
        }
      })
      .catch((err) => {
        const code = (err as { code?: string })?.code ?? '';
        if (code === 'auth/unauthorized-domain') {
          setAuthError(getUnauthorizedDomainMessage());
        } else if (code && code !== 'auth/null-user') {
          setAuthError(`Google sign-in could not be completed (${code}). Allow popups for this site and try again.`);
        }
      });

    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);

      if (!nextUser || !nextUser.emailVerified) {
        setIsAdmin(false);
        setAuthReady(true);
        return;
      }

      try {
        let foundAdminDoc = false;
        try {
          const snap = await getDoc(doc(db, 'admins', nextUser.uid));
          foundAdminDoc = snap.exists();
        } catch {
          foundAdminDoc = false;
        }
        if (foundAdminDoc) {
          setIsAdmin(true);
          return;
        }
        // Only the verified admin passes the admins collection list rule (zero email exposure in client bundle)
        await getDocs(query(collection(db, 'admins'), limit(1)));
        setIsAdmin(true);
      } catch {
        setIsAdmin(false);
      } finally {
        setAuthReady(true);
      }
    });

    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      if (!cred.user.emailVerified) {
        setAuthError('Your Google email address needs to be verified before signing in.');
      }
      return cred.user;
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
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
            const redirectCode = (redirectErr as { code?: string })?.code ?? '';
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
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signOut(auth);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-out failed.');
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        isAdmin,
        authBusy,
        authError,
        signInWithGoogle,
        signOutUser,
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
