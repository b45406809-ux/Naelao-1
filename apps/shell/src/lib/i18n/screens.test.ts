// D22.W10: every screen string has all ten languages, its own key, and the same placeholders in each.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import nextConfig from "../../../next.config.mjs";
import { SUPPORTED_LOCALES } from "./catalog";
import { screen } from "./screen";
import { SYSTEM } from "./system";

const dir = fileURLToPath(new URL("./screens/", import.meta.url));
const areas = readdirSync(dir).filter((file) => file.endsWith(".strings.ts"));
const loader = createRequire(import.meta.url)("../../../scripts/english-only-loader.cjs") as (source: string) => string;
const run = (source: string) => {
  const exports = {} as { SYSTEM: Record<string, string[]> };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports });
  return exports.SYSTEM;
};
const tables = areas.map((file) => [file, run(readFileSync(dir + file, "utf8"))] as const);
const names = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\s*(?=[},])/g)].map((m) => m[1]))].sort().join();

describe("screen strings", () => {
  it.each(tables)("%s has ten filled columns with matching placeholders", (_file, rows) => {
    for (const [key, row] of Object.entries(rows)) {
      expect(row.length, key).toBe(SUPPORTED_LOCALES.length);
      for (const value of row) {
        expect(value.trim(), key).not.toBe("");
        expect(names(value), `${key}: ${value}`).toBe(names(row[0]!));
      }
    }
  });

  it("no key is used twice", () => {
    const keys = [...Object.keys(SYSTEM), ...tables.flatMap(([, rows]) => Object.keys(rows))];
    expect(keys.filter((key, at) => keys.indexOf(key) !== at)).toEqual([]);
  });

  it("every area is loaded by the server and trimmed to English in the browser", () => {
    const all = readFileSync(dir + "all.ts", "utf8");
    const config = nextConfig.webpack!({ module: { rules: [] } } as never, { isServer: false } as never) as { module: { rules: Array<{ test: RegExp }> } };
    for (const [file, rows] of tables) {
      expect(all).toContain(`./${file.replace(".strings.ts", "")}"`);
      expect(config.module.rules.some((rule) => rule.test.test(`/x/apps/shell/src/lib/i18n/screens/${file}`)), file).toBe(true);
      const trimmed = run(loader(readFileSync(dir + file, "utf8")));
      expect(JSON.stringify(trimmed)).toBe(JSON.stringify(Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, [row[0]]]))));
    }
  });
});

describe("screen()", () => {
  afterEach(() => { delete (globalThis as { document?: unknown }).document; });

  it("words a message in the page's language", () => {
    const t = screen({ "test.hello": ["Hi {name}", "a", "Hola {name}", "b", "c", "d", "e", "f", "g", "h"] });
    expect(t("test.hello", { name: "Ada" })).toBe("Hi Ada");
    (globalThis as { document?: unknown }).document = { documentElement: { lang: "es" } };
    expect(t("test.hello", { name: "Ada" })).toBe("Hola Ada");
  });
});
