"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { NaelaoJwtClaims } from "@naelao/types";
import { adoptCookieSession, COOKIE_HEADER, isCookieSession } from "./cookie-session";
import { getApiBase, getBillingSubscription, login as apiLogin, loginSecondFactor as apiSecondFactor, secondFactor, register as apiRegister, type AuthResponse } from "./api";
import {
  storeToken,
  clearToken,
  getStoredToken,
  decodeTokenClaims,
  isTokenExpired,
} from "./auth";

// ── AuthContext ───────────────────────────────────────────────────────────────

export interface AuthContextValue {
  token: string | null;
  claims: NaelaoJwtClaims | null;
  planTier: string | null;
  /** Resolves with a challenge when the account needs a second factor; no session exists yet then. */
  login(email: string, password: string): Promise<{ challenge: string } | void>;
  completeLogin(challenge: string, code: string): Promise<void>;
  register(email: string, password: string, orgName?: string): Promise<{ ok: true; message: string }>;
  logout(): Promise<void>;
  isAuthenticated: boolean;
  /** False until localStorage has been read on mount. A hard reload of any nested route must
   *  gate its redirect-to-login on this — otherwise the child route's own effect (which fires
   *  BEFORE this provider's own hydration effect, since React runs effects child-first within a
   *  single mount commit) sees the default `isAuthenticated: false` and bounces to /login even
   *  when a valid token exists in storage. This was a real, reproducible bug on every nested
   *  nested /dashboard/* route before this field existed. */
  isHydrated: boolean;
}

export const AuthContext = createContext<AuthContextValue>({
  token: null,
  claims: null,
  planTier: null,
  login: async () => {},
  completeLogin: async () => {},
  register: async () => ({ ok: true, message: "" }),
  logout: async () => {},
  isAuthenticated: false,
  isHydrated: false,
});

export function AuthProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [token, setToken] = useState<string | null>(null);
  const [claims, setClaims] = useState<NaelaoJwtClaims | null>(null);
  const [planTier, setPlanTier] = useState<string | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);

  // Initialize from localStorage on mount
  useEffect(() => {
    const stored = getStoredToken();
    if (stored) {
      const decoded = decodeTokenClaims(stored);
      if (decoded && !isTokenExpired(decoded)) {
        // A token saved before cookie mode moves into the cookie before the console uses it.
        void adoptCookieSession(stored).catch(() => stored).then((held) => {
          storeToken(held);
          setToken(held);
          setClaims(decoded);
          setIsHydrated(true);
        });
        return;
      }
      // Token expired — clear it
      clearToken();
    }
    setIsHydrated(true);
  }, []);

  // Plan tier is mutable subscription state, so re-read the server-authoritative value after
  // hydration instead of inferring it from the JWT (which intentionally carries no plan claim).
  useEffect(() => {
    if (!token) {
      setPlanTier(null);
      return;
    }
    let active = true;
    void getBillingSubscription()
      .then((subscription) => {
        if (active) setPlanTier(subscription.plan_tier);
      })
      .catch(() => {
        // Keep the plan returned by login/register when a refresh request is temporarily offline.
      });
    return () => { active = false; };
  }, [token]);

  // Auto-logout when token expires
  useEffect(() => {
    if (!claims) return;
    const expiresAt = claims.exp * 1000;
    const msUntilExpiry = expiresAt - Date.now();
    if (msUntilExpiry <= 0) {
      void logout().catch(() => {
        // An expired JWT is already rejected by the server; clear it even if the epoch bump
        // cannot be reached so an expired browser token is not retained indefinitely.
        clearToken();
        setToken(null);
        setClaims(null);
        setPlanTier(null);
        if (typeof window !== "undefined") window.location.href = "/login";
      });
      return;
    }
    const timer = setTimeout(() => {
      void logout().catch(() => {
        clearToken();
        setToken(null);
        setClaims(null);
        setPlanTier(null);
        if (typeof window !== "undefined") window.location.href = "/login";
      });
    }, msUntilExpiry);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claims]);

  const login = useCallback(async (email: string, password: string): Promise<{ challenge: string } | void> => {
    const res = await apiLogin(email, password);
    if ("two_factor_required" in res) return { challenge: res.challenge };
    await adoptSession(res);
    return undefined;
  }, []);

  const completeLogin = useCallback(async (challenge: string, code: string) => {
    await adoptSession(await apiSecondFactor(challenge, secondFactor(code)));
  }, []);

  async function adoptSession(res: AuthResponse): Promise<void> {
    const decoded = decodeTokenClaims(res.token);
    if (!decoded || isTokenExpired(decoded)) throw new Error("Authentication service returned an invalid token");
    const held = await adoptCookieSession(res.token);
    storeToken(held);
    setToken(held);
    setClaims(decoded);
    setPlanTier(res.user.plan_tier);
  }

  const register = useCallback(
    async (email: string, password: string, orgName?: string) => {
      return apiRegister(email, password, orgName);
    },
    []
  );

  const logout = useCallback(async () => {
    const currentToken = token;
    if (currentToken) {
      const response = isCookieSession(currentToken)
        ? await fetch("/api/session", { method: "DELETE", headers: { [COOKIE_HEADER]: "1" } })
        : await fetch(`${getApiBase()}/v1/auth/revoke`, { method: "POST", headers: { authorization: `Bearer ${currentToken}` } });
      if (!response.ok && response.status !== 401) {
        throw new Error(`Could not revoke this account session (${response.status}). Try signing out again.`);
      }
    }
    clearToken();
    setToken(null);
    setClaims(null);
    setPlanTier(null);
    if (typeof window !== "undefined") {
      window.location.href = "/login";
    }
  }, [token]);

  const value: AuthContextValue = {
    token,
    claims,
    planTier,
    login,
    completeLogin,
    register,
    logout,
    isAuthenticated: token !== null && claims !== null,
    isHydrated,
  };

  return React.createElement(AuthContext.Provider, { value }, children);
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
