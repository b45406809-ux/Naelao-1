import { MESSAGES, SOURCE_LOCALE, type Locale, type MessageKey } from "./catalog";
import { directionFor, translate, type MessageValues } from "./format";

// Hook-up point for components: createTranslator(locale) returns t(key, values). Unknown locales resolve to English.
export function resolveLocale(value: string | null | undefined): Locale {
  if (value === "ar" || value?.startsWith("ar-")) return "ar";
  return SOURCE_LOCALE;
}

export function createTranslator(locale: string) {
  const resolved = resolveLocale(locale);
  return {
    locale: resolved,
    dir: directionFor(resolved),
    t: (key: MessageKey, values?: MessageValues) => translate(MESSAGES, resolved, key, values),
  };
}
