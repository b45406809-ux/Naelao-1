import { fileURLToPath } from 'node:url';

if (process.env.NODE_ENV === 'development') {
  const { setupDevPlatform } = await import('@cloudflare/next-on-pages/next-dev');
  await setupDevPlatform();
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // D22.W13: the browser gets the message table in English only (src/lib/i18n/Messages.tsx brings the rest).
  webpack(config, { isServer }) {
    if (!isServer) config.module.rules.push({ test: /[\\/]src[\\/]lib[\\/]i18n[\\/](system|screens[\\/][a-z-]+\.strings)\.ts$/, enforce: 'pre', use: fileURLToPath(new URL('./scripts/english-only-loader.cjs', import.meta.url)) });
    return config;
  },
  // D22.W11: page routes get their headers (with a per-request CSP nonce) from src/middleware.ts, which skips files
  // with an extension. These cover those, so no CSP is added here for page routes.
  async headers() {
    const shared = [
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), payment=(), microphone=(self)' },
    ];
    return [
      // /api/* is left alone: the proxy passes on what the API sends, including app previews.
      { source: '/((?!api/).*)', headers: shared },
      { source: '/offline.html', headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }] },
    ];
  },
};

export default nextConfig;
