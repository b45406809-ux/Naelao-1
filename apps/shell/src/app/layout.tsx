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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // D22.W10: the person's stored locale drives lang and dir; no cookie means en/ltr.
  const { locale, dir } = resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value);
  return (
    <html lang={locale} dir={dir} data-theme="light">
      <body>{children}</body>
    </html>
  );
}
