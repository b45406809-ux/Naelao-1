import { RTL_LOCALES, SOURCE_LOCALE, type MessageKey } from "./catalog";

export type MessageValues = Record<string, string | number>;

// Minimal ICU subset: {name} substitution, and {name, plural, [=N] one {...} ... other {...}} with nested braces.
// Unknown keys fall back to the English source so a missing translation never shows a raw key.
export function formatIcu(pattern: string, values: MessageValues, locale: string): string {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const open = pattern.indexOf("{", i);
    if (open < 0) { out += pattern.slice(i); break; }
    out += pattern.slice(i, open);
    const close = matchBrace(pattern, open);
    if (close < 0) { out += pattern.slice(open); break; }
    const body = pattern.slice(open + 1, close);
    out += formatArgument(body, values, locale);
    i = close + 1;
  }
  return out;
}

function matchBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i += 1) {
    if (s[i] === "{") depth += 1;
    else if (s[i] === "}") { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function formatArgument(body: string, values: MessageValues, locale: string): string {
  const parts = body.split(",").map((p) => p.trim());
  const name = parts[0] ?? "";
  const raw = values[name];
  if (parts[1] === "plural") {
    const n = Number(raw ?? 0);
    const rest = body.slice(body.indexOf("plural") + "plural".length + 1);
    const options = parsePluralOptions(rest);
    const exact = options.get(`=${n}`);
    if (exact !== undefined) return formatIcu(exact, { ...values, [name]: n }, locale).replace(/#/g, String(n));
    const category = new Intl.PluralRules(locale).select(n);
    const chosen = options.get(category) ?? options.get("other") ?? "";
    return formatIcu(chosen, { ...values, [name]: n }, locale).replace(/#/g, String(n));
  }
  return raw === undefined ? `{${name}}` : String(raw);
}

function parsePluralOptions(s: string): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    const brace = s.indexOf("{", i);
    if (brace < 0) break;
    const key = s.slice(i, brace).trim();
    const close = matchBrace(s, brace);
    if (close < 0) break;
    map.set(key, s.slice(brace + 1, close));
    i = close + 1;
  }
  return map;
}

export function translate(
  catalog: Record<string, Record<string, string>>,
  locale: string,
  key: MessageKey,
  values: MessageValues = {},
): string {
  const pattern = catalog[locale]?.[key] ?? catalog[SOURCE_LOCALE]?.[key] ?? key;
  return formatIcu(pattern, values, locale);
}

export function directionFor(locale: string): "ltr" | "rtl" {
  const base = locale.split("-")[0] ?? locale;
  return RTL_LOCALES.has(base) ? "rtl" : "ltr";
}

// Pseudo-locale for CI: accents every ASCII letter and pads by ~30%, so truncation, hard-coded English and string
// concatenation show up in review. Placeholders and plural syntax are left intact.
const ACCENTS: Record<string, string> = { a: "á", e: "é", i: "í", o: "ó", u: "ú", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú", c: "ç", n: "ñ", y: "ý" };
export function pseudoLocalize(pattern: string): string {
  let out = "";
  let depth = 0;
  for (const ch of pattern) {
    if (ch === "{") depth += 1;
    if (ch === "}") depth -= 1;
    out += depth > 0 || !/[A-Za-z]/.test(ch) ? ch : ACCENTS[ch] ?? ch;
  }
  // Pad with a visible tail so layouts that clip short strings are caught.
  const visible = pattern.replace(/\{[^}]*\}/g, "").length;
  return `[${out}${"·".repeat(Math.ceil(visible * 0.3))}]`;
}
