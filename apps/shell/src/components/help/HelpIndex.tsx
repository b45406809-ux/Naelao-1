"use client";

import * as React from "react";
import { HELP_ARTICLES, searchHelpArticles, type HelpArticle } from "@/lib/help-index";
import { createTranslator } from "@/lib/i18n/translator";

// 11.G4: searchable help index. Copy comes from the i18n catalog (11.G15). Results are announced politely.
export function HelpIndex({ articles = HELP_ARTICLES, locale = "en" }: { articles?: readonly HelpArticle[]; locale?: string }) {
  const { t, dir } = createTranslator(locale);
  const [query, setQuery] = React.useState("");
  const results = React.useMemo(() => searchHelpArticles(query, articles), [query, articles]);
  return (
    <div dir={dir}>
      <label htmlFor="help-search" className="sr-only">{t("help.search.placeholder")}</label>
      <input
        id="help-search"
        type="search"
        value={query}
        placeholder={t("help.search.placeholder")}
        onChange={(event) => setQuery(event.target.value)}
        autoComplete="off"
      />
      <p role="status" aria-live="polite">{t("help.search.results", { count: results.length })}</p>
      <ul aria-label="Help articles">
        {results.map((article) => (
          <li key={article.id}>
            {article.href ? <a href={article.href}><strong>{article.title}</strong></a> : <strong>{article.title}</strong>}
            <p>{article.summary}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
