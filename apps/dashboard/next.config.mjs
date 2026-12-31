import { setupDevPlatform } from '@cloudflare/next-on-pages/next-dev';

if (process.env.NODE_ENV === 'development') {
  await setupDevPlatform();
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // D01.M3.1 / D22.W11: the builder dashboard loads only its own code and is never framed.
  async headers() {
    // The API origin this build calls, which in local and test runs is plain http.
    const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787').origin;
    const policy = [
      "default-src 'self'",
      // Next's inline hydration scripts need 'unsafe-inline' until they carry a nonce.
      `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      `connect-src 'self' ${apiOrigin} https: wss:${process.env.NODE_ENV === 'development' ? ' ws://localhost:* ws://127.0.0.1:*' : ''}`,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ');
    return [{ source: '/:path*', headers: [
      { key: 'Content-Security-Policy', value: policy },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), payment=(), microphone=()' },
    ] }];
  },
};

export default nextConfig;
