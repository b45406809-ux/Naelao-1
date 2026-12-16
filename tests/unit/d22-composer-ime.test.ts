import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D22.W6 / D22.M2.2: Enter must not send or submit while an IME composition is active.
// Source-level check: every Enter-to-send handler in Chat.tsx ignores composing keystrokes.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHAT = readFileSync(join(ROOT, "apps/shell/src/components/Chat.tsx"), "utf8");

describe("D22.W6 composer IME safety", () => {
  const enterHandlers = CHAT.match(/e(?:vent)?\.key === "Enter" && !e(?:vent)?\.shiftKey/g) ?? [];

  it("finds the composer and edit Enter handlers", () => {
    expect(enterHandlers.length).toBeGreaterThanOrEqual(3);
  });

  it("every Enter handler ignores keystrokes during IME composition", () => {
    const guarded = CHAT.match(/e(?:vent)?\.key === "Enter" && !e(?:vent)?\.shiftKey && !e(?:vent)?\.nativeEvent\.isComposing/g) ?? [];
    expect(guarded.length).toBe(enterHandlers.length);
  });
});
