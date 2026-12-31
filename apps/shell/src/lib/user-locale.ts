import { directionFor } from "./i18n/format";
import { resolveLocale, type AnyLocale } from "./i18n/translator";

// D22.W10: the root layout takes the person's chosen language from this cookie, and without one the browser's.
export const LOCALE_COOKIE = "naelao_locale";

const offered = (tag: string): AnyLocale | null => {
  const found = resolveLocale(tag);
  return found !== "en" || /^en\b/i.test(tag) ? found : null;
};

/** First offered language of an Accept-Language header, by preference. */
function fromHeader(header: string | null | undefined): AnyLocale | null {
  const wanted = (header ?? "").split(",").map((part) => {
    const [tag = "", ...params] = part.trim().split(";");
    const q = params.map((param) => /^\s*q=([\d.]+)/.exec(param)?.[1]).find(Boolean);
    return { tag, q: q === undefined ? 1 : Number(q) };
  }).filter((item) => item.tag && item.q > 0).sort((a, b) => b.q - a.q);
  for (const item of wanted) { const found = offered(item.tag); if (found) return found; }
  return null;
}

export function resolveUserLocale(chosen: string | null | undefined, acceptLanguage?: string | null): { locale: AnyLocale; dir: "ltr" | "rtl" } {
  const locale = (chosen ? offered(chosen) : null) ?? fromHeader(acceptLanguage) ?? "en";
  return { locale, dir: directionFor(locale) };
}

/** The choice made in Settings. An empty value goes back to the browser's language. */
export function localeCookie(locale: string, secure: boolean): string {
  return `${LOCALE_COOKIE}=${locale}; path=/; max-age=${locale ? 31_536_000 : 0}; samesite=lax${secure ? "; secure" : ""}`;
}

/** A Space's default for its new members: the cookie to set, or null when the person chose or it is not offered. */
export function defaultLocaleCookie(language: string | null | undefined, cookies: string, secure: boolean): string | null {
  if (!language || new RegExp(`(?:^|; )${LOCALE_COOKIE}=`).test(cookies)) return null;
  const found = offered(language);
  return found ? localeCookie(found, secure) : null;
}
