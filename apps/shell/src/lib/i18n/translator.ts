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

/** The language of the page being looked at: the root layout puts it on <html>. English outside a browser. */
export function currentLocale(): AnyLocale {
  return resolveLocale(typeof document === "undefined" ? null : document.documentElement?.lang);
}

export function t(key: MessageKey, values?: MessageValues): string {
  return createTranslator(currentLocale()).t(key, values);
}
