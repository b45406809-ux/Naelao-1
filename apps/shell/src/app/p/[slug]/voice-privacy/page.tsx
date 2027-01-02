// Voice and privacy. Outside (shell), so no sign-in. Staging only until the owner approves it for production.

import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import * as React from "react";
import { createTranslator } from "@/lib/i18n/translator";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";
import { VOICE_PRIVACY_ON, VOICE_PRIVACY_TEXT } from "@/lib/voice-privacy";
import "@/lib/i18n/screens/shell";
import { t as words } from "@/lib/i18n/screens/bots";
import type { MessageKey } from "@/lib/i18n/catalog";

const translate = () => createTranslator(resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language")).locale).t;

export function generateMetadata(): Metadata {
  return { title: words("bots.voicePrivacy") };
}

export default function VoicePrivacyPage() {
  if (!VOICE_PRIVACY_ON()) notFound();
  const t = translate();
  return (
    <main className="n-stack" style={{ maxWidth: 680, margin: "0 auto", padding: "32px 20px" }}>
      <h1>{words("bots.voicePrivacy")}</h1>
      <p lang="en" dir="ltr" style={{ margin: 0 }}>{VOICE_PRIVACY_TEXT}</p>
      <p><a className="n-link" href="/">{t("a11y.back" as MessageKey)}</a></p>
    </main>
  );
}
