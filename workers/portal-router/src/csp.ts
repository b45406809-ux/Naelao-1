// D01.M3.1: Content-Security-Policy for Space portal HTML responses. Wiring (lead, index.ts is not
// owned by this lane): on every HTML response that the router proxies to a portal page, set
// `Content-Security-Policy` to `portalContentSecurityPolicy({ embed: path.startsWith("/embed/") })`.
// Ruling: script-src keeps 'unsafe-inline' for the same reason as the shell (Next inline hydration);
// cost if wrong: inline injected script still runs. Next step: nonce/hash the Next inline scripts.

export interface PortalCspOptions {
  /** Embed routes may be framed by any parent site, as the portal's existing embed contract allows. */
  embed: boolean;
}

export function portalContentSecurityPolicy(options: PortalCspOptions): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' blob: https:",
    "connect-src 'self' https: wss:",
    "frame-src 'self' blob: data: https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${options.embed ? "*" : "'self'"}`,
  ].join("; ");
}
