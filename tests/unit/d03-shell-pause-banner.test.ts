import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D03.W5 / D03.M2.3: the chat surfaces of a paused bot show the paused banner (owner, group and customer wording).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("D03.W5 paused bot banner is wired into the bot's session", () => {
  it("the session derives the banner from bot_paused and the kind of chat", () => {
    const session = read("apps/shell/src/ui/shell/Session.tsx");
    expect(session).toMatch(/note=\{paused \? <Note tone="warn">/);
    expect(session).toMatch(/pauseNotice\(\{ paused: true, kind: chatKind\(thread\), botName: name \}\)/);
  });
});
