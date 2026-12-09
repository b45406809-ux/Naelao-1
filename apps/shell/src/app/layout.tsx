import type { Metadata } from "next";
import "./globals.css";
import "./live.css";
import "./live-scale.css";
import "./live-mobile.css";

export const metadata: Metadata = {
  title: "Naelao",
  description: "Sign in to your product",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light">
      <body>{children}</body>
    </html>
  );
}
