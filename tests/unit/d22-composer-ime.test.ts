import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D22.W6 / D22.M2.2: Enter must not send or submit while an IME composition is active.
// Source-level check: every Enter-to-send handler of the chat ignores composing keystrokes.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(ROOT, "apps/shell/src/ui", path), "utf8");

describe("D22.W6 composer IME safety", () => {
  it.each(["chat/ChatPanel.tsx", "shell/NewSession.tsx"])("%s ignores Enter during IME composition", (file) => {
    const source = read(file);
    const enter = source.match(/event\.key === "Enter" && !event\.shiftKey/g) ?? [];
    const guarded = source.match(/event\.key === "Enter" && !event\.shiftKey && !event\.nativeEvent\.isComposing/g) ?? [];
    expect(enter.length).toBeGreaterThan(0);
    expect(guarded.length).toBe(enter.length);
  });

  it("the message box leaves its key handler before looking at Enter while composing", () => {
    const source = read("chat/Composer.tsx");
    const guard = source.indexOf("if (event.nativeEvent.isComposing) return;");
    expect(guard).toBeGreaterThan(-1);
    expect(source.indexOf('event.key === "Enter"')).toBeGreaterThan(guard);
  });
});
