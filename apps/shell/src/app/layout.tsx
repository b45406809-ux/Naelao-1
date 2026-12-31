import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";
import { ServiceWorker } from "@/ui/ServiceWorker";
import "@/ui/ui.css";

export const metadata: Metadata = {
  title: "Naelao",
  description: "Sign in to your product",
  // D22.W12: installable PWA. The manifest and offline page live in public/.
  manifest: "/manifest.webmanifest",
};

export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: [{ media: "(prefers-color-scheme: light)", color: "#FAFAF7" }, { media: "(prefers-color-scheme: dark)", color: "#121317" }] };

// Reading the locale cookie makes every route dynamic, and Cloudflare Pages runs dynamic routes only
// on the Edge runtime. Without this, next-on-pages refused "/" and "/_not-found" and every staging
// shell deploy since 2026-12-16 failed (seen 2026-12-20).
export const runtime = "edge";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // D22.W10: the chosen language, else the browser's, drives lang and dir.
  const { locale, dir } = resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language"));
  return (
    <html lang={locale} dir={dir} suppressHydrationWarning>
      {/* L3: self-hosted fonts (public/fonts). A <link>, not a CSS @import: the built stylesheet dropped the @import. */}
      <head>
        <link rel="stylesheet" href="/fonts/fonts.css" />
        {/* Sets light or dark before the first paint. */}
        <script nonce={headers().get("x-nonce") ?? undefined} src="/theme.js" suppressHydrationWarning />
      </head>
      <body>{children}<ServiceWorker /></body>
    </html>
  );
}
