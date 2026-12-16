import type { Metadata } from "next";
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
  return (
    <html lang="en" data-theme="light">
      <body>{children}</body>
    </html>
  );
}
