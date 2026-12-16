import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import i18n from 'i18next';
import { SUPPORTED_LANGUAGES } from '../constants/languages';
import { backend, primeAuthCache, resetApiCache, setSessionUser, setUnauthorizedHandler } from '../services/backend';
import { onRealtimeEvent, setRealtimeIdentity } from '../services/realtime';
import { invalidateCache } from '../services/requestCache';

const AuthContext = createContext(null);

/** Keys an earlier version of the app kept a session token under. Removed on load. */
const LEGACY_KEYS = ['ma_auth_user', 'ma_auth_token'];

/*
 * The server sets an httpOnly cookie on sign-in. Nothing about the session is stored
 * here and page scripts cannot read it: who is signed in is whatever GET /auth/me says.
 */

/**
 * True when a sign-in or verification response started a session: it names the user
 * and is not asking for a further step (a verification code, or the second step of a
 * two-step sign-in, which answers `{ requiresTwoFactor, challenge }` and no session).
 * @param {object} res
 * @returns {boolean}
 */
const startedSession = (res) => Boolean(res?.user && !res.requiresVerification && !res.requiresTwoFactor);

/**
 * The body of a request that the bot check may guard: the token of the widget is added
 * only when the page has one.
 * @param {object} body
 * @param {string|null} [captchaToken]
 * @returns {object}
 */
const withCaptcha = (body, captchaToken) => (captchaToken ? { ...body, captchaToken } : body);

/**
 * Context provider that manages authentication state for the app. It restores the
 * session by asking /auth/me who is signed in, and exposes auth actions
 * through context: refreshUser, register, login, verifyTwoFactor, requestPhoneLogin,
 * verifyPhoneLogin, verifyEmail, verifyPhone, resendVerification,
 * resendPhoneVerification, confirmingPassword, and logout, plus the current user and
 * loading flag.
 * @param {{children: React.ReactNode}} props - Child components to wrap.
 * @returns {JSX.Element} The auth context provider.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // How many calls that check the current password are in flight (see confirmingPassword).
  const passwordChecks = useRef(0);

  // On load, ask the server who is signed in.
  useEffect(() => {
    let cancelled = false;
    try {
      LEGACY_KEYS.forEach((key) => localStorage.removeItem(key));
    } catch {
      // Storage may be unavailable (private mode); nothing depends on it.
    }
    const signedOut = () => {
      setSessionUser(null);
      setUser(null);
    };
    backend
      .me()
      .then((res) => {
        if (cancelled) return;
        if (res?.user) {
          setSessionUser(res.user.id);
          setUser(res.user);
        } else {
          signedOut();
        }
      })
      .catch((err) => {
        if (cancelled) return;
        // Only discard the session when the server rejected it.
        // A network failure or a 5xx must not log the user out.
        const status = err?.response?.status;
        if (status === 401 || status === 403) signedOut();
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The live connection is identified when it opens, so it has to know when the
  // signed-in user changes (sign-in, sign-out, an expired session).
  const userId = user?.id || null;
  useEffect(() => {
    if (!loading) setRealtimeIdentity(userId);
  }, [loading, userId]);

  // An administrator's decision on a verification request can change what the account
  // is (verified, a dealer), so the user is read again when one arrives.
  useEffect(() => {
    if (!userId) return undefined;
    return onRealtimeEvent('me:verification', () => {
      invalidateCache('me:');
      backend
        .me()
        .then((res) => {
          if (res?.user) {
            setUser(res.user);
            primeAuthCache(res.user);
          }
        })
        .catch(() => {});
    });
  }, [userId]);

  // Session expiry mid-visit: the first authenticated call that comes back 401 drops
  // the session, so protected pages redirect to login and pollers stop hammering 401s.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      // A wrong current password also answers 401; that is not an ended session.
      if (passwordChecks.current > 0) return;
      setSessionUser(null);
      setUser(null);
      resetApiCache();
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const value = useMemo(() => {
    const setSession = (nextUser) => {
      const changed = (user?.id || null) !== (nextUser?.id || null);
      setSessionUser(nextUser?.id || null);
      setUser(nextUser);
      if (changed) resetApiCache();
      if (nextUser) primeAuthCache(nextUser);
    };

    const refreshUser = async () => {
      if (!user) return;
      try {
        // Drop the cached answer so the next call really asks the server.
        invalidateCache('me:');
        const res = await backend.me();
        if (res?.user) {
          setUser(res.user);
          primeAuthCache(res.user);
        }
      } catch (err) {
        console.error('Failed to refresh user:', err);
      }
    };

    // Starts the session a sign-in answered with. The answer of a sign-in does not say
    // whether an administrator must still turn on two-step sign-in; /auth/me does
    // (`twoFactorRequired`), so it is asked before the page moves on.
    const signIn = async (nextUser) => {
      setSession(nextUser);
      if (nextUser?.role !== 'admin' || nextUser.twoFactorEnabled || nextUser.twoFactorRequired) return;
      try {
        invalidateCache('me:');
        const res = await backend.me();
        if (res?.user?.id === nextUser.id) {
          setUser(res.user);
          primeAuthCache(res.user);
        }
      } catch {
        // The administrator pages say what is missing when the server refuses them.
      }
    };

    return {
      user,
      authLoading: loading,
      refreshUser,
      register: async ({ name, email, password, phone, acceptTerms, captchaToken }) => {
        // The first email and SMS are written in the language the form was read in.
        const language = SUPPORTED_LANGUAGES.includes(i18n.resolvedLanguage) ? i18n.resolvedLanguage : undefined;
        const res = await backend.register(
          withCaptcha({ name, email, password, phone, acceptTerms, language }, captchaToken)
        );
        if (startedSession(res)) setSession(res.user);
        return res;
      },
      // Resolves with the server's answer. For an account with two-step sign-in on that
      // is `{ requiresTwoFactor: true, challenge }` and nobody is signed in yet: the page
      // asks for the code and calls verifyTwoFactor.
      login: async ({ email, password, captchaToken }) => {
        const res = await backend.login(withCaptcha({ email, password }, captchaToken));
        if (res?.requiresTwoFactor) return res;
        await signIn(res.user);
        return res;
      },
      // The second step: the challenge of the first one and a code from the
      // authenticator app, or a recovery code.
      verifyTwoFactor: async ({ challenge, code }) => {
        const res = await backend.verifyTwoFactor({ challenge, code });
        if (startedSession(res)) await signIn(res.user);
        return res;
      },
      requestPhoneLogin: async ({ phone, captchaToken }) => backend.requestPhoneLogin(withCaptcha({ phone }, captchaToken)),
      verifyPhoneLogin: async ({ phone, code }) => {
        const res = await backend.verifyPhoneLogin({ phone, code });
        if (startedSession(res)) await signIn(res.user);
        return res;
      },
      /**
       * Runs a signed-in call that checks the current password (turning two-step
       * sign-in on or off). The server answers a wrong password with 401
       * INVALID_CREDENTIALS, which must not sign this tab out the way an ended session
       * does; any other 401 still does.
       * @param {() => Promise<*>} call
       * @returns {Promise<*>}
       */
      confirmingPassword: async (call) => {
        passwordChecks.current += 1;
        try {
          return await call();
        } catch (err) {
          if (err?.response?.status === 401 && err.response.data?.code !== 'INVALID_CREDENTIALS') setSession(null);
          throw err;
        } finally {
          passwordChecks.current -= 1;
        }
      },
      verifyEmail: async ({ email, code }) => {
        const res = await backend.verifyEmail({ email, code });
        if (!startedSession(res)) return res;
        setSession(res.user);
        return { ...res, signedIn: true };
      },
      verifyPhone: async ({ email, code }) => {
        const res = await backend.verifyPhone({ email, code });
        if (!startedSession(res)) return res;
        setSession(res.user);
        return { ...res, signedIn: true };
      },
      resendVerification: async ({ email }) => backend.resendVerification({ email }),
      resendPhoneVerification: async ({ email }) => backend.resendPhoneVerification({ email }),
      // Accepts the terms in force and takes the account the server answers with.
      acceptTerms: async () => {
        const res = await backend.acceptTerms();
        if (res?.user) {
          invalidateCache('me:');
          setUser(res.user);
          primeAuthCache(res.user);
        }
        return res;
      },
      logout: () => {
        // Ends the session on the server too, so the cookie stops working everywhere.
        backend.logout().catch(() => {});
        setSession(null);
      },
    };
  }, [user, loading]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * Hook to access the auth context. Throws if used outside an AuthProvider.
 * @returns {object} The auth context value (user, authLoading, and auth actions).
 */
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
