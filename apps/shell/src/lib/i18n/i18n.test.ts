import { describe, expect, it } from "vitest";
import { MESSAGES, SOURCE_LOCALE, SUPPORTED_LOCALES, type MessageKey } from "./catalog";
import { directionFor, formatIcu, pseudoLocalize, translate } from "./format";
import { createTranslator, resolveLocale } from "./translator";

const sourceKeys = Object.keys(MESSAGES[SOURCE_LOCALE]) as MessageKey[];
// Argument names: {name} or {name, plural, ...}. Plural branch labels such as {No ...} are not arguments.
const placeholderNames = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\s*(?=[},])/g)].map((m) => m[1] as string))].sort();

describe("D22.W10 i18n catalog", () => {
  it("has English and right-to-left locales", () => {
    expect(SUPPORTED_LOCALES).toContain("ar");
    expect(directionFor("ar")).toBe("rtl");
    expect(directionFor("en")).toBe("ltr");
    expect(directionFor("ar-EG")).toBe("rtl");
  });

  it("missing-key test: every supported locale defines every English key", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const keys = Object.keys(MESSAGES[locale]);
      const missing = sourceKeys.filter((key) => !keys.includes(key));
      expect(missing, `locale ${locale} is missing keys`).toEqual([]);
    }
  });

  it("missing-key test: no locale defines a key that English does not have", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const extra = Object.keys(MESSAGES[locale]).filter((key) => !sourceKeys.includes(key as MessageKey));
      expect(extra, `locale ${locale} has unknown keys`).toEqual([]);
    }
  });

  it("every translation keeps the same placeholder names as the English source", () => {
    for (const key of sourceKeys) {
      for (const locale of SUPPORTED_LOCALES) {
        expect(placeholderNames(MESSAGES[locale][key]), `${locale} ${key}`).toEqual(placeholderNames(MESSAGES[SOURCE_LOCALE][key]));
      }
    }
  });

  it("falls back to the English source for a key a locale does not define", () => {
    const catalog = { en: { "a.b": "Hello {name}" }, xx: {} as Record<string, string> };
    expect(translate(catalog, "xx", "a.b" as MessageKey, { name: "Ada" })).toBe("Hello Ada");
  });

  it("returns the key itself rather than an empty string when no locale has it", () => {
    expect(translate({ en: {} }, "en", "nope.key" as MessageKey)).toBe("nope.key");
  });
});

describe("ICU subset", () => {
  it("substitutes named placeholders and leaves unknown ones visible", () => {
    expect(formatIcu("Hi {name}, {missing}", { name: "Ada" }, "en")).toBe("Hi Ada, {missing}");
  });

  it("selects plural forms with Intl.PluralRules and substitutes #", () => {
    expect(formatIcu("{count, plural, one {# file} other {# files}}", { count: 1 }, "en")).toBe("1 file");
    expect(formatIcu("{count, plural, one {# file} other {# files}}", { count: 3 }, "en")).toBe("3 files");
  });

  it("uses exact-match plural branches before categories", () => {
    expect(formatIcu("{count, plural, =0 {none} one {# item} other {# items}}", { count: 0 }, "en")).toBe("none");
  });

  it("uses Arabic plural categories for the RTL locale", () => {
    const pattern = "{count, plural, one {واحد} two {اثنان} few {# قليل} many {# كثير} other {# آخر}}";
    expect(formatIcu(pattern, { count: 1 }, "ar")).toBe("واحد");
    expect(formatIcu(pattern, { count: 2 }, "ar")).toBe("اثنان");
    expect(formatIcu(pattern, { count: 5 }, "ar")).toBe("5 قليل");
  });
});

describe("translator hook-up", () => {
  it("resolves a tag to its offered language and anything else to English", () => {
    expect(resolveLocale("ar-EG")).toBe("ar");
    expect(resolveLocale("fr-CA")).toBe("fr");
    expect(resolveLocale("de")).toBe("en");
    expect(resolveLocale(null)).toBe("en");
  });

  it("gives components a translator with the direction to apply", () => {
    const en = createTranslator("en-US");
    expect(en.dir).toBe("ltr");
    expect(en.t("chat.empty.start", { bot: "Ada" })).toBe("Ask Ada anything");
    const ar = createTranslator("ar");
    expect(ar.dir).toBe("rtl");
    expect(ar.t("chat.empty.start", { bot: "Ada" })).toContain("Ada");
  });
});

describe("pseudo-locale CI", () => {
  it("accents text, keeps placeholders intact and pads for truncation checks", () => {
    const out = pseudoLocalize("Ask {bot} anything");
    expect(out.startsWith("[")).toBe(true);
    expect(out).toContain("{bot}");
    expect(out).toContain("Á");
    expect(out.length).toBeGreaterThan("Ask {bot} anything".length);
  });

  it("every English message renders under the pseudo-locale without losing a placeholder", () => {
    for (const key of sourceKeys) {
      const pseudo = pseudoLocalize(MESSAGES.en[key]);
      for (const name of placeholderNames(MESSAGES.en[key])) expect(pseudo, `${key} lost {${name}}`).toContain(`{${name}`);
    }
  });
});
