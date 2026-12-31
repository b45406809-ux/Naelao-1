// D22.W10: screen text lives next to the screens that use it (screens/*.strings.ts), so it loads with their code
// and not with the first page. The browser build keeps the English column only; see Messages.tsx for the rest.
import { MESSAGES, SUPPORTED_LOCALES, type MessageKey } from "./catalog";
import type { MessageValues } from "./format";
import { t } from "./translator";

export function screen<Rows extends Record<string, readonly string[]>>(rows: Rows) {
  SUPPORTED_LOCALES.forEach((locale, column) => {
    const table = MESSAGES[locale] as Record<string, string>;
    for (const [key, row] of Object.entries(rows)) if (row[column] !== undefined) table[key] ??= row[column];
  });
  return (key: keyof Rows & string, values?: MessageValues): string => t(key as MessageKey, values);
}
