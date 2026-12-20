import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";
import "./globals.css";
import "./live.css";
import "./live-scale.css";
import "./live-mobile.css";

export const metadata: Metadata = {
  title: "Naelao",
  description: "Sign in to your product",
  // D22.W12: installable PWA. The manifest and offline page live in public/.
  manifest: "/manifest.webmanifest",
};

export const viewport = { themeColor: "#4f46e5" };

// Reading the locale cookie makes every route dynamic, and Cloudflare Pages runs dynamic routes only
// on the Edge runtime. Without this, next-on-pages refused "/" and "/_not-found" and every staging
// shell deploy since 2026-12-16 failed (seen 2026-12-20).
export const runtime = "edge";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // D22.W10: the person's stored locale drives lang and dir; no cookie means en/ltr.
  const { locale, dir } = resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value);
  return (
    <html lang={locale} dir={dir} data-theme="light">
      {/* L3: self-hosted fonts (public/fonts). A <link>, not a CSS @import: the built stylesheet dropped the @import. */}
      <head>
        <link rel="stylesheet" href="/fonts/fonts.css" />
      </head>
      <body>{children}</body>
    </html>
  );
}
