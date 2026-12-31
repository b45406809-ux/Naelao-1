// 11.G15: the accessibility statement. Outside (shell), so no sign-in. It claims only what is built, and no standard.

import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import * as React from "react";
import { getProductBySlug, getShellManifest } from "@/lib/api";
import { createTranslator } from "@/lib/i18n/translator";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";
import "@/lib/i18n/screens/shell";
import type { MessageKey } from "@/lib/i18n/catalog";

const translate = () => createTranslator(resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language")).locale).t;

export function generateMetadata(): Metadata {
  return { title: translate()("shell.page.a11y.meta" as MessageKey) };
}

export default async function AccessibilityPage({ params }: { params: { slug: string } }) {
  const t = translate();
  // The same support contact the app's Help uses. The statement still shows when it cannot be read.
  const contact = await getProductBySlug(params.slug).then((product) => getShellManifest(product.space_id)).then((manifest) => manifest.legal?.support_contact ?? null).catch(() => null);
  return (
    <main className="n-stack" style={{ maxWidth: 680, margin: "0 auto", padding: "32px 20px" }}>
      <h1>{t("a11y.title")}</h1>
      {(["a11y.intro", "a11y.status", "a11y.done", "a11y.limits", "a11y.report"] as const).map((key) => <p key={key} style={{ margin: 0 }}>{t(key)}</p>)}
      <p>{contact ? <a className="n-link" href={/^(https?:|mailto:)/i.test(contact) ? contact : `mailto:${contact}`}>{t("a11y.write")}</a> : t("a11y.noContact")}</p>
      <p><a className="n-link" href="/">{t("a11y.back")}</a></p>
    </main>
  );
}
