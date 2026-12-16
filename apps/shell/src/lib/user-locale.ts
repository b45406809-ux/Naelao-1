import { directionFor } from "./i18n/format";
import { resolveLocale } from "./i18n/translator";

// D22.W10: the root layout reads the person's locale from this cookie. Absent or unsupported values
// resolve to English, so the default stays en/ltr.
export const LOCALE_COOKIE = "naelao_locale";

export function resolveUserLocale(value: string | null | undefined): { locale: string; dir: "ltr" | "rtl" } {
  const locale = resolveLocale(value);
  return { locale, dir: directionFor(locale) };
}
