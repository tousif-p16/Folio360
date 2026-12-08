import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { clearDocumentThumbnailCache } from '@/features/certificates/documentThumbnailCache';
import { authService } from '@/services/api';
import { ApiClientError, httpClient, tokenStore } from '@/services/http';
import type { CurrentUser } from '@/types/api';

export interface RegisterOutcome {
  user: CurrentUser;
  requiresVerification: boolean;
  verificationEmailSent: boolean;
  message?: string;
}

interface AuthContextValue {
  user: CurrentUser | null;
  isAuthenticated: boolean;
  isInitializing: boolean;
  login: (email: string, password: string) => Promise<CurrentUser>;
  register: (fullName: string, email: string, password: string) => Promise<RegisterOutcome>;
  exchangeOAuth: (code: string, codeVerifier?: string) => Promise<CurrentUser>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);

  const clearClientSession = useCallback(() => {
    tokenStore.clear();
    clearDocumentThumbnailCache();
    setUser(null);
  }, []);

  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const token = await httpClient.tryRestoreSession();
        if (token && active) {
          const me = await authService.me();
          if (active && (me.email_verified ?? me.is_email_verified)) {
            setUser(me);
          } else if (active) {
            tokenStore.clear();
            clearDocumentThumbnailCache();
            setUser(null);
          }
        }
      } catch {
        tokenStore.clear();
        clearDocumentThumbnailCache();
        if (active) setUser(null);
      } finally {
        if (active) setIsInitializing(false);
      }
    }
    restore();
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await authService.login({ email, password });
    if (!(res.user.email_verified ?? res.user.is_email_verified)) {
      tokenStore.clear();
      setUser(null);
      throw new ApiClientError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Please verify your email address before signing in.',
      );
    }
    let resolvedUser = res.user;
    try {
      resolvedUser = await authService.me();
    } catch {
      // Fall back to login response user if /auth/me hydration fails transiently
    }
    setUser(resolvedUser);
    return resolvedUser;
  }, []);

  const register = useCallback(
    async (fullName: string, email: string, password: string): Promise<RegisterOutcome> => {
      const res = await authService.register({ full_name: fullName, email, password });
      const requiresVerification =
        !(res.user.email_verified ?? res.user.is_email_verified) || !res.access_token;

      if (requiresVerification) {
        tokenStore.clear();
        setUser(null);
      } else {
        setUser(res.user);
      }

      return {
        user: res.user,
        requiresVerification,
        verificationEmailSent: res.verification_email_sent !== false,
        message: res.message,
      };
    },
    [],
  );

  const exchangeOAuth = useCallback(async (code: string, codeVerifier?: string) => {
    const res = await authService.exchangeOAuthCode({ code, code_verifier: codeVerifier });
    if (!(res.user.email_verified ?? res.user.is_email_verified)) {
      tokenStore.clear();
      setUser(null);
      throw new ApiClientError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Please verify your email address before signing in.',
      );
    }
    let resolvedUser = res.user;
    try {
      resolvedUser = await authService.me();
    } catch {
      // Fall back to OAuth exchange user if /auth/me hydration fails transiently
    }
    setUser(resolvedUser);
    return resolvedUser;
  }, []);

  const logout = useCallback(async () => {
    try {
      await authService.logout();
    } finally {
      clearDocumentThumbnailCache();
      setUser(null);
    }
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      await authService.logoutAll();
    } finally {
      clearDocumentThumbnailCache();
      setUser(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    if (refreshInFlightRef.current) {
      return refreshInFlightRef.current;
    }

    const promise = (async () => {
      if (!tokenStore.getAccessToken()) {
        clearClientSession();
        return;
      }
      try {
        const me = await authService.me();
        if (me.email_verified ?? me.is_email_verified) {
          setUser(me);
        } else {
          clearClientSession();
        }
      } catch (err) {
        if (
          err instanceof ApiClientError &&
          (err.status === 401 ||
            err.status === 403 ||
            err.code === 'UNAUTHENTICATED' ||
            err.code === 'TOKEN_EXPIRED' ||
            err.code === 'INVALID_ACCESS_TOKEN')
        ) {
          clearClientSession();
        }
      } finally {
        refreshInFlightRef.current = null;
      }
    })();

    refreshInFlightRef.current = promise;
    return promise;
  }, [clearClientSession]);

  const contextValue = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      isInitializing,
      login,
      register,
      exchangeOAuth,
      logout,
      logoutAll,
      refreshUser,
    }),
    [user, isInitializing, login, register, exchangeOAuth, logout, logoutAll, refreshUser],
  );

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
