import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D22.W6 / D22.M2.2: Enter must not send or submit while an IME composition is active.
// Source-level check: every Enter-to-send handler of the chat ignores composing keystrokes.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(ROOT, "apps/shell/src/ui", path), "utf8");

describe("D22.W6 composer IME safety", () => {
  it("composing means isComposing or Safari's keyCode 229", () => {
    expect(read("chat/cards.tsx")).toContain("event.nativeEvent.isComposing || event.keyCode === 229");
  });

  it.each(["chat/ChatPanel.tsx", "chat/cards.tsx", "shell/NewSession.tsx", "shell/Palette.tsx"])("every Enter handler of %s ignores IME composition", (file) => {
    const lines = read(file).split("\n").filter((line) => line.includes('event.key === "Enter"'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain("composing(event)");
  });

  it("the message box leaves its key handler before looking at Enter while composing", () => {
    const source = read("chat/Composer.tsx");
    const guard = source.indexOf("if (event.nativeEvent.isComposing) return;");
    expect(guard).toBeGreaterThan(-1);
    expect(source.indexOf('event.key === "Enter"')).toBeGreaterThan(guard);
  });
});
