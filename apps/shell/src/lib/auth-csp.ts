// D01.M3.1 / D22.M6.4 / D22.W11: Content-Security-Policy and security headers for shell HTML responses.
//
// Ruling (2026-12-16, D22.W11): script-src is nonce-based with 'strict-dynamic' and no 'unsafe-inline'. The middleware
// generates a fresh nonce per request, sends it to Next through the request header CSP (Next 14 applies it to its own
// inline bootstrap scripts), and returns the same policy on the response. Cost if wrong: hydration scripts without the
// nonce are blocked and pages stay blank. Verify on staging in a browser (T2) before any production rollout.
// style-src keeps 'unsafe-inline' because React inline style attributes are used throughout. 'unsafe-eval' and
// plain-http localhost connections are allowed only under `next dev` (NODE_ENV "development"); without them no page
// hydrates or reaches the local API. Built pages (staging, production) never get either. Session credentials stay in HttpOnly cookies on the /api/naelao proxy.

export const SHELL_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  // Voice calls need the microphone from this origin; everything else is denied.
  "Permissions-Policy": "camera=(), geolocation=(), payment=(), microphone=(self)",
};

export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

// What `next dev` alone needs: its webpack runtime evaluates strings, and the local test/dev API is plain http.
const DEV_LOCAL_ORIGINS = " http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*";

export function shellContentSecurityPolicy(nonce: string): string {
  if (!/^[A-Za-z0-9+/=]{16,64}$/.test(nonce)) throw new Error("invalid CSP nonce");
  const dev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' blob: https:",
    `connect-src 'self' https: wss:${dev ? DEV_LOCAL_ORIGINS : ""}`,
    "frame-src 'self' blob: data: https:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

// Kept for callers that only need the static policy shape (no nonce yet).
export const SHELL_CONTENT_SECURITY_POLICY = shellContentSecurityPolicy("AAAAAAAAAAAAAAAAAAAAAA==");

export function withShellCsp<T extends { headers: Headers }>(response: T, policy: string = SHELL_CONTENT_SECURITY_POLICY): T {
  response.headers.set("Content-Security-Policy", policy);
  for (const [name, value] of Object.entries(SHELL_SECURITY_HEADERS)) response.headers.set(name, value);
  return response;
}
