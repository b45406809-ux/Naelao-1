// D22.W13 / D22.W10: the browser bundle carries English only; the root layout hands over the active language.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../../../next.config.mjs";
import RootLayout from "../../app/layout";
import { MESSAGES } from "./catalog";
import { Messages } from "./Messages";
import { SYSTEM, SYSTEM_LOCALES } from "./system";
import { createTranslator, t } from "./translator";

const chosen = vi.hoisted(() => ({ locale: "en" }));
vi.mock("next/headers", () => ({ cookies: () => ({ get: () => ({ value: chosen.locale }) }), headers: () => new Headers() }));
vi.mock("@/ui/ui.css", () => ({}));

const loader = createRequire(import.meta.url)("../../../scripts/english-only-loader.cjs") as (source: string) => string;
const source = readFileSync(fileURLToPath(new URL("./system.ts", import.meta.url)), "utf8");

const rule = (isServer: boolean) => {
  const config = nextConfig.webpack!({ module: { rules: [] } } as never, { isServer } as never) as { module: { rules: Array<{ test: RegExp }> } };
  return config.module.rules.find((item) => item.test.test("/x/apps/shell/src/lib/i18n/system.ts"));
};

describe("client bundle", () => {
  it("gets every message in English and no other language", () => {
    const exports = {} as { SYSTEM: Record<string, string[]>; SYSTEM_LOCALES: string[] };
    vm.runInNewContext(ts.transpileModule(loader(source), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports });
    expect(JSON.stringify(exports.SYSTEM)).toBe(JSON.stringify(Object.fromEntries(Object.entries(SYSTEM).map(([key, row]) => [key, [row[0]]]))));
    expect([...exports.SYSTEM_LOCALES]).toEqual([...SYSTEM_LOCALES]);
  });

  it("is built with the English-only table, the server with all of them", () => {
    expect(rule(false)).toBeDefined();
    expect(rule(true)).toBeUndefined();
  });

  it("has the handed-over language before its children render", () => {
    const before = MESSAGES.fr;
    const Child = () => <>{createTranslator("fr").t("a11y.title")}</>;
    expect(renderToStaticMarkup(<Messages locale="fr" strings={{ ...before, "a11y.title": "registered" }}><Child /></Messages>)).toBe("registered");
    MESSAGES.fr = before;
  });

  it("words the server's HTML in the request's language", () => {
    const Child = () => <>{t("a11y.title")}</>;
    expect(renderToStaticMarkup(<Messages locale="fr" strings={null}><Child /></Messages>)).toBe(MESSAGES.fr["a11y.title"]);
    renderToStaticMarkup(<Messages locale="en" strings={null} />);
  });

  it("is handed only the active language by the root layout", () => {
    const handed = (locale: string) => {
      chosen.locale = locale;
      const body = React.Children.toArray((RootLayout({ children: null }) as React.ReactElement).props.children)[1] as React.ReactElement;
      return (React.Children.toArray(body.props.children) as React.ReactElement[]).find((item) => item.type === Messages)!.props.strings;
    };
    expect(handed("ar")).toEqual(MESSAGES.ar);
    expect(handed("en")).toBeNull();
  });
});
