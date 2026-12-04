if (process.env.NODE_ENV === 'development') {
  const { setupDevPlatform } = await import('@cloudflare/next-on-pages/next-dev');
  await setupDevPlatform();
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@naelao/ui'],
  // Canonical bot/chat URLs reuse the existing project/thread pages, preserving their auth,
  // data loading, and query parameters. Legacy project/thread bookmarks remain valid.
  async rewrites() {
    return [
      { source: '/p/:slug/bots/:botId', destination: '/p/:slug/projects/:botId' },
      { source: '/p/:slug/bots/:botId/chats/:chatId', destination: '/p/:slug/projects/:botId/threads/:chatId' },
    ];
  },
};

export default nextConfig;
