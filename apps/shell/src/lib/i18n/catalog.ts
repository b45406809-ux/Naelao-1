// D22.W10 / D22.M6.1: ICU-style message catalog for the shell. English is the source of truth; the rows live in
// system.ts. Placeholders are {name}; plurals are {name, plural, one {...} other {...}} and use Intl.PluralRules.

import { SYSTEM, SYSTEM_LOCALES } from "./system";

export const SOURCE_LOCALE = "en" as const;
export const SUPPORTED_LOCALES = SYSTEM_LOCALES;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export type MessageKey = keyof typeof SYSTEM;

/** Machine translated; no native speaker has reviewed them. */
export const UNREVIEWED_LOCALES: ReadonlySet<Locale> = new Set(SUPPORTED_LOCALES.filter((locale) => locale !== SOURCE_LOCALE));
/** Accented, bracketed English, for finding text that does not come from the catalog. */
export const PSEUDO_LOCALE = "en-XA";

// In the browser the rows carry English only (scripts/english-only-loader.cjs); another language is registered by Messages.tsx.
export const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map((locale, column) =>
  [locale, Object.fromEntries(Object.entries(SYSTEM).flatMap(([key, row]) => row[column] === undefined ? [] : [[key, row[column]]]))])) as Record<Locale, Record<MessageKey, string>>;

export function registerMessages(locale: Locale, messages: Record<MessageKey, string>): void {
  MESSAGES[locale] = messages;
}

export const LANGUAGE_NAMES: Record<Locale, string> = { en: "English", ar: "العربية", es: "Español", fr: "Français", pt: "Português", ru: "Русский", zh: "中文", hi: "हिन्दी", bn: "বাংলা", ur: "اردو" };

export const RTL_LOCALES: ReadonlySet<string> = new Set(["ar", "he", "fa", "ur"]);

export function isSupportedLocale(value: string): value is Locale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}
