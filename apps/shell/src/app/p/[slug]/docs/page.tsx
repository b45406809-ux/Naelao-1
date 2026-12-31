// Public help pages (11.G4). Outside (shell), so no sign-in. Search is a plain form, so it works without scripts.

import type { Metadata } from "next";
import * as React from "react";
import { TOPICS, findTopics } from "@/ui/panels/people/help-topics";
import { cookies, headers } from "next/headers";
import "@/lib/i18n/screens/shell";
import type { MessageKey } from "@/lib/i18n/catalog";
import { createTranslator } from "@/lib/i18n/translator";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";

const translate = () => {
  const { t } = createTranslator(resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language")).locale);
  return (key: string) => t(key as MessageKey);
};

export function generateMetadata(): Metadata {
  const t = translate();
  return { title: t("shell.page.docs.title"), description: t("shell.page.docs.description") };
}

export default function DocsPage({ searchParams }: { searchParams?: { q?: string | string[] } }) {
  const query = typeof searchParams?.q === "string" ? searchParams.q.slice(0, 100) : "";
  const found = findTopics(query, TOPICS);
  const t = translate();
  return (
    <main className="n-stack" style={{ maxWidth: 680, margin: "0 auto", padding: "32px 20px" }}>
      <h1>{t("shell.page.docs.title")}</h1>
      <form className="n-line" role="search">
        <input className="n-input" type="search" name="q" defaultValue={query} aria-label={t("shell.page.docs.search")} placeholder={t("shell.page.docs.search")} style={{ flex: "1 1 200px", width: "auto" }} />
        <button className="n-btn dark big" type="submit">{t("shell.search")}</button>
      </form>
      {found.length ? null : <p className="n-grey">{t("shell.page.docs.none")}</p>}
      {found.map((topic) => (
        <section key={topic.id} id={topic.id}>
          <h2 style={{ fontSize: 16, marginBottom: 4 }}>{topic.title}</h2>
          <p style={{ margin: 0 }}>{topic.text}</p>
        </section>
      ))}
      <p><a className="n-link" href="/">{t("shell.page.docs.back")}</a></p>
    </main>
  );
}
