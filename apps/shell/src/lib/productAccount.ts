// End-user auth client, scoped to ONE product (spaceId) — ported from
// apps/portal/src/lib/productAccount.ts (Three-Tier Platform Model, Phase 6). A person could be
// signed into several different builder products in the same browser, so session state is keyed
// per spaceId, never global.

import { clearOfflineChats, keepOfflineChatsFor } from "./offline-chats";
import { t } from "./i18n/screens/shell";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

export interface ProductEndUser {
  end_user_id: string;
  session_token: string;
  expires_at: string;
  /** Email verification is required before a new account can sign in. */
  email_verification_required?: boolean;
}

function storageKey(spaceId: string): string {
  return `naelao_product_session:${spaceId}`;
}

export function getProductSession(spaceId: string): ProductEndUser | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(storageKey(spaceId));
    return raw ? (JSON.parse(raw) as ProductEndUser) : null;
  } catch {
    return null;
  }
}

// D01.W6: with cookie sessions on, the token lives in an HttpOnly cookie (/api/session) and only the
// marker "cookie" is stored here. Calls made with that marker go through the /api/naelao proxy.
const cookieSessions = () => process.env.NEXT_PUBLIC_COOKIE_SESSIONS === "true";
const COOKIE_HEADERS = { "content-type": "application/json", "x-naelao-cookie-session": "1" };

export async function adoptCookieSession(spaceId: string, session: ProductEndUser): Promise<ProductEndUser> {
  if (!cookieSessions() || !session.session_token?.startsWith("nps_")) return session;
  const response = await fetch("/api/session", {
    method: "POST", headers: COOKIE_HEADERS,
    body: JSON.stringify({ space_id: spaceId, end_user_id: session.end_user_id, session_token: session.session_token, expires_at: session.expires_at }),
  });
  // Fail the sign-in rather than fall back to keeping the token where scripts can read it.
  if (!response.ok) throw new Error(t("shell.page.error.secureSession"));
  return { ...session, session_token: "cookie" };
}

function storeProductSession(spaceId: string, session: ProductEndUser): void {
  keepOfflineChatsFor(session.end_user_id);
  try {
    localStorage.setItem(storageKey(spaceId), JSON.stringify(session));
  } catch {
    /* ignore */
  }
}

export async function upgradeStoredSession(spaceId: string): Promise<ProductEndUser | null> {
  const session = getProductSession(spaceId);
  if (!session || !cookieSessions() || !session.session_token?.startsWith("nps_") || new Date(session.expires_at) <= new Date()) return session;
  try {
    const upgraded = await adoptCookieSession(spaceId, session);
    storeProductSession(spaceId, upgraded);
    return upgraded;
  } catch {
    return session;
  }
}

export function clearProductSession(spaceId: string): void {
  clearOfflineChats();
  try {
    localStorage.removeItem(storageKey(spaceId));
  } catch {
    /* ignore */
  }
}

export function isSignedIn(spaceId: string): boolean {
  const session = getProductSession(spaceId);
  if (!session) return false;
  return new Date(session.expires_at) > new Date();
}

async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let message = t("shell.page.error.requestFailed", { status: String(res.status) });
    try {
      const b = (await res.json()) as { message?: string; error_code?: string };
      message = b.message ?? b.error_code ?? message;
    } catch {
      /* use default message */
    }
    throw Object.assign(new Error(message), { status: res.status });
  }
  return res.json() as Promise<T>;
}

export async function signUp(
  spaceId: string,
  email: string,
  password: string,
  displayName?: string
): Promise<ProductEndUser> {
  const session = await call<ProductEndUser>(`/v1/spaces/${spaceId}/end-users/signup`, {
    email,
    password,
    ...(displayName ? { display_name: displayName } : {}),
  });
  const stored = await adoptCookieSession(spaceId, session);
  storeProductSession(spaceId, stored);
  return stored;
}

export async function logIn(spaceId: string, email: string, password: string): Promise<ProductEndUser> {
  const session = await call<ProductEndUser>(`/v1/spaces/${spaceId}/end-users/login`, { email, password });
  const stored = await adoptCookieSession(spaceId, session);
  storeProductSession(spaceId, stored);
  return stored;
}

export async function requestWhatsAppLogin(spaceId: string, phone: string): Promise<{ ok: boolean; message: string }> {
  return call(`/v1/spaces/${spaceId}/end-users/request-whatsapp-login`, { phone });
}

export async function verifyWhatsAppLogin(
  spaceId: string,
  input: { phone?: string; code?: string; token?: string }
): Promise<ProductEndUser> {
  const session = await call<ProductEndUser>(`/v1/spaces/${spaceId}/end-users/verify-whatsapp-login`, input);
  const stored = await adoptCookieSession(spaceId, session);
  storeProductSession(spaceId, stored);
  return stored;
}

export async function logOut(spaceId: string): Promise<void> {
  const session = getProductSession(spaceId);
  if (session?.session_token === "cookie") {
    const response = await fetch("/api/session", { method: "DELETE", headers: COOKIE_HEADERS });
    if (!response.ok) throw new Error(t("shell.page.error.revoke", { status: String(response.status) }));
  } else if (session?.end_user_id && session.session_token) {
    const response = await fetch(`${API_URL}/v1/spaces/${encodeURIComponent(spaceId)}/end-users/logout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ end_user_id: session.end_user_id, session_token: session.session_token }),
    });
    if (!response.ok) throw new Error(t("shell.page.error.revoke", { status: String(response.status) }));
  }
  clearProductSession(spaceId);
}

/** Redeems a verification token — either from the emailed link's ?token= or pasted in by hand
 *  (the fallback path when the email couldn't carry a clickable link, or a link goes stale). */
export async function verifyEmail(spaceId: string, token: string): Promise<{ ok: boolean; message: string }> {
  return call(`/v1/spaces/${spaceId}/end-users/verify-email`, { token });
}

/** Always resolves with the same generic response whether or not the account exists/is already
 *  verified — mirrors the backend's own "never reveal account existence" contract. */
export async function resendVerification(spaceId: string, email: string): Promise<{ ok: boolean; message: string }> {
  return call(`/v1/spaces/${spaceId}/end-users/resend-verification`, { email });
}

export async function requestPasswordReset(spaceId: string, email: string): Promise<{ ok: boolean; message: string }> {
  return call(`/v1/spaces/${spaceId}/end-users/request-password-reset`, { email });
}

export async function resetPassword(spaceId: string, token: string, newPassword: string): Promise<{ ok: boolean; message: string }> {
  return call(`/v1/spaces/${spaceId}/end-users/reset-password`, { token, new_password: newPassword });
}

const GOOGLE_PENDING_KEY = "naelao_google_signin";

/** Sends the browser to Google. The secret kept here is what lets only this tab finish the sign-in. */
export async function startGoogleSignIn(spaceId: string, slug: string): Promise<void> {
  const binding = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(binding));
  const bindingHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const { url, state } = await call<{ url: string; state: string }>(`/v1/spaces/${spaceId}/end-users/google/start`, { binding_hash: bindingHash });
  sessionStorage.setItem(GOOGLE_PENDING_KEY, JSON.stringify({ spaceId, slug, binding, state }));
  window.location.assign(url);
}

/** Finishes the redirect from Google and returns the product slug to go back to. */
export async function completeGoogleSignIn(code: string, state: string): Promise<string> {
  const raw = sessionStorage.getItem(GOOGLE_PENDING_KEY);
  const pending = raw ? (JSON.parse(raw) as { spaceId: string; slug: string; binding: string; state: string }) : null;
  if (!pending || pending.state !== state) throw new Error(t("shell.page.error.notStartedHere"));
  sessionStorage.removeItem(GOOGLE_PENDING_KEY);
  const session = await call<ProductEndUser>(`/v1/spaces/${pending.spaceId}/end-users/google/complete`, { code, state, binding: pending.binding });
  storeProductSession(pending.spaceId, await adoptCookieSession(pending.spaceId, session));
  return pending.slug;
}
