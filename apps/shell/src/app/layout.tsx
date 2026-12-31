import type { Metadata } from "next";
import * as React from "react";
import { cookies, headers } from "next/headers";
import { MESSAGES, type MessageKey } from "@/lib/i18n/catalog";
import { createTranslator } from "@/lib/i18n/translator";
import "@/lib/i18n/screens/all";
import { Messages } from "@/lib/i18n/Messages";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";
import { ServiceWorker } from "@/ui/ServiceWorker";
import "@/ui/ui.css";

export function generateMetadata(): Metadata {
  const { locale } = resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language"));
  return {
    title: "Naelao",
    description: createTranslator(locale).t("shell.meta.description" as MessageKey),
    // D22.W12: installable PWA. The manifest and offline page live in public/.
    manifest: "/manifest.webmanifest",
  };
}

export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", interactiveWidget: "resizes-content" as const, themeColor: [{ media: "(prefers-color-scheme: light)", color: "#FAFAF7" }, { media: "(prefers-color-scheme: dark)", color: "#121317" }] };

// Reading the locale cookie makes every route dynamic, and Cloudflare Pages runs dynamic routes only
// on the Edge runtime. Without this, next-on-pages refused "/" and "/_not-found" and every staging
// shell deploy since 2026-12-16 failed (seen 2026-12-20).
export const runtime = "edge";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // D22.W10: the chosen language, else the browser's, drives lang and dir.
  const { locale, dir } = resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language"));
  // D22.W13: the browser bundle has English only, so the page is handed its own language. en-XA is made from English.
  const language = locale === "en" || locale === "en-XA" ? "en" : locale;
  return (
    <html lang={locale} dir={dir} suppressHydrationWarning>
      {/* L3: self-hosted fonts (public/fonts). A <link>, not a CSS @import: the built stylesheet dropped the @import. */}
      <head>
        <link rel="stylesheet" href="/fonts/fonts.css" />
        {/* Sets light or dark before the first paint. */}
        <script nonce={headers().get("x-nonce") ?? undefined} src="/theme.js" suppressHydrationWarning />
      </head>
      <body><Messages locale={language} strings={language === "en" ? null : MESSAGES[language]}>{children}<ServiceWorker /></Messages></body>
    </html>
  );
}
