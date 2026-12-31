import { isSupportedLocale, MESSAGES, PSEUDO_LOCALE, SOURCE_LOCALE, type Locale, type MessageKey } from "./catalog";
import { directionFor, pseudoLocalize, translate, type MessageValues } from "./format";

export type AnyLocale = Locale | typeof PSEUDO_LOCALE;

/** "es-MX" is "es"; anything not offered is English. */
export function resolveLocale(value: string | null | undefined): AnyLocale {
  if (value === PSEUDO_LOCALE) return PSEUDO_LOCALE;
  const base = value?.split("-")[0]?.toLowerCase() ?? "";
  return isSupportedLocale(base) ? base : SOURCE_LOCALE;
}

export function createTranslator(locale: string) {
  const resolved = resolveLocale(locale);
  return {
    locale: resolved,
    dir: directionFor(resolved),
    t: (key: MessageKey, values?: MessageValues) => resolved === PSEUDO_LOCALE
      ? translate({ [PSEUDO_LOCALE]: { [key]: pseudoLocalize(MESSAGES.en[key]) } }, PSEUDO_LOCALE, key, values)
      : translate(MESSAGES, resolved, key, values),
  };
}

let renderLocale: string | null = null;
/** Server rendering has no document; Messages sets the request's language so the server words match the browser's. */
export function setRenderLocale(locale: string): void {
  renderLocale = locale;
}

/** The language of the page being looked at: the root layout puts it on <html>. */
export function currentLocale(): AnyLocale {
  return resolveLocale(typeof document === "undefined" ? renderLocale : document.documentElement?.lang);
}

export function t(key: MessageKey, values?: MessageValues): string {
  return createTranslator(currentLocale()).t(key, values);
}

/** The tag for Intl dates and numbers: the page's language, with the browser's region when it is the same language. */
export function dateLocale(): string {
  const locale = currentLocale();
  const base = locale === PSEUDO_LOCALE ? SOURCE_LOCALE : locale;
  const browser = typeof navigator === "undefined" ? undefined : navigator.language;
  return browser && browser.split("-")[0]?.toLowerCase() === base ? browser : base;
}

/** "3 hours ago" in the page's language. */
export function timeAgo(amount: number, unit: Intl.RelativeTimeFormatUnit, style: Intl.RelativeTimeFormatStyle = "short"): string {
  return new Intl.RelativeTimeFormat(dateLocale(), { style, numeric: "always" }).format(-amount, unit);
}
