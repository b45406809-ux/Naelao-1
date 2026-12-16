// D01.M3.1: Content-Security-Policy for shell HTML responses.
//
// Ruling: script-src keeps 'unsafe-inline' because Next 14 App Router hydration scripts are inline and
// need nonce plumbing that cannot be verified without a browser run on staging. Cost if wrong: a script
// injection still runs inline code, so the policy limits network exfiltration and framing rather than
// blocking all XSS. Next step: nonce or hash the Next inline scripts and drop 'unsafe-inline' (T2 check).
// 'unsafe-eval' is never allowed. Session credentials stay in HttpOnly cookies on the /api/naelao proxy.
export const SHELL_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' blob: https:",
  "connect-src 'self' https: wss:",
  "frame-src 'self' blob: data: https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

export function withShellCsp<T extends { headers: Headers }>(response: T): T {
  response.headers.set("Content-Security-Policy", SHELL_CONTENT_SECURITY_POLICY);
  return response;
}
