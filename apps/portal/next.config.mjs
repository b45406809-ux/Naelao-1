/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // D22.W11 / D22.M6.4: the same header set on every portal page. Only /embed/* may be framed by other sites.
  async headers() {
    // The API origin this build calls, which in local and test runs is plain http.
    const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787').origin;
    const dev = process.env.NODE_ENV === 'development';
    const policy = (frameAncestors) => [
      "default-src 'self'",
      // Next's inline hydration scripts need 'unsafe-inline' until they carry a nonce.
      `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      `connect-src 'self' ${apiOrigin} https: wss:${dev ? ' ws://localhost:* ws://127.0.0.1:*' : ''}`,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      `frame-ancestors ${frameAncestors}`,
    ].join('; ');
    const shared = [
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), payment=(), microphone=()' },
    ];
    return [
      {
        // No X-Frame-Options here: it has no "allow any site" value, and frame-ancestors says it.
        source: '/embed/:path*',
        headers: [{ key: 'Content-Security-Policy', value: policy('*') }, ...shared],
      },
      {
        source: '/((?!embed/).*)',
        headers: [{ key: 'Content-Security-Policy', value: policy("'self'") }, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }, ...shared],
      },
    ];
  },
};

export default nextConfig;
