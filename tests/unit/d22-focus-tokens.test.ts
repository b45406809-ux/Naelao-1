import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D22.W4 / D22.M1: keyboard focus ring must be visible: >= 3:1 against the surfaces it sits on, in light and
// dark themes, and the global :focus-visible rule must use the dedicated --focus-ring token.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOKENS = readFileSync(join(ROOT, "packages/ui/src/tokens.css"), "utf8");
const STYLES = readFileSync(join(ROOT, "packages/ui/src/styles.css"), "utf8");

function block(css: string, selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`selector not found: ${selector}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unclosed block");
}

function tokenValue(scope: string, name: string): string {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(scope);
  if (!match) throw new Error(`token --${name} missing`);
  return match[1].trim();
}

function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const channels = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const lightScope = block(TOKENS, ":root");
const darkScope = block(TOKENS, '[data-theme="dark"]');

describe("D22.W4 focus visibility tokens", () => {
  it("defines --focus-ring in light and dark themes", () => {
    expect(() => tokenValue(lightScope, "focus-ring")).not.toThrow();
    expect(() => tokenValue(darkScope, "focus-ring")).not.toThrow();
  });

  it("focus ring is at least 3:1 against page and surface backgrounds in light theme", () => {
    const ring = tokenValue(lightScope, "focus-ring");
    expect(contrast(ring, tokenValue(lightScope, "bg"))).toBeGreaterThanOrEqual(3);
    expect(contrast(ring, tokenValue(lightScope, "surface"))).toBeGreaterThanOrEqual(3);
  });

  it("focus ring is at least 3:1 against page and surface backgrounds in dark theme", () => {
    const ring = tokenValue(darkScope, "focus-ring");
    expect(contrast(ring, tokenValue(darkScope, "bg"))).toBeGreaterThanOrEqual(3);
    expect(contrast(ring, tokenValue(darkScope, "surface"))).toBeGreaterThanOrEqual(3);
  });

  it("global :focus-visible rule draws a 2px outline using the focus-ring token", () => {
    const rule = /:focus-visible\{([^}]*)\}/.exec(STYLES);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/outline:\s*2px solid var\(--focus-ring[,)]/);
  });
});

describe("D22.W4 no outline is removed without a replacement", () => {
  const UI = readFileSync(join(ROOT, "apps/shell/src/ui/ui.css"), "utf8");
  const ring = /outline:\s*2px solid var\(--(ink|focus-ring)\)/;

  it.each([
    [".n-search input", ".n-search:focus-within"],
    [".n-palette-input input", ".n-palette-input:focus-within"],
    [".n-new-ask textarea", ".n-new-ask:focus-within"],
  ])("shell %s shows focus on its container", (_field, container) => {
    expect(block(UI, container)).toMatch(ring);
  });

  it("every shell rule that removes an outline has a listed replacement", () => {
    const removed = [...UI.matchAll(/^([^\n{]+?)\s*\{[^}\n]*outline:\s*none/gm)].map((match) => match[1].trim());
    expect(removed.sort()).toEqual([".n-compose textarea", ".n-input:focus", ".n-new-ask textarea", ".n-palette-input input", ".n-search input"]);
    expect(block(UI, ".n-compose:focus-within")).toMatch(/border-color:\s*var\(--ink\)/);
    expect(block(UI, ".n-input:focus ")).toMatch(/border-color:\s*var\(--ink\)/);
  });

  it("the shared search bar shows focus", () => {
    expect(block(STYLES, ".search-bar:focus-within")).toMatch(ring);
  });
});
