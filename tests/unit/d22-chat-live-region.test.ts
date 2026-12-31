import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D22.W5 / D22.M2.1: the message list is a log landmark; streaming deltas are not announced; a polite status
// announces completed replies; user and streaming bubbles carry dir="auto".
// Source-level checks on the chat panel; the browser pass is
// the T2 axe/NVDA checklist recorded per release.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHAT = readFileSync(join(ROOT, "apps/shell/src/ui/chat/ChatPanel.tsx"), "utf8");

describe("D22.W5 chat live region", () => {
  it("the message list is role=log with streaming live updates turned off", () => {
    const list = /<div className="n-msgs"[^>]*>/.exec(CHAT);
    expect(list).not.toBeNull();
    expect(list![0]).toMatch(/role="log"/);
    expect(list![0]).toMatch(/aria-live="off"/);
  });

  it("a polite status region announces a reply only when it completed", () => {
    expect(CHAT).toMatch(/role="status"\s+aria-live="polite"[^>]*data-testid="chat-reply-announcer">\{announcement\}</);
    // Stopped, failed and interrupted turns stay silent; the browser behaviour is in 07-conversation.spec.ts.
    expect(CHAT).toMatch(/!run\.stopped && !engine\.error && !engine\.interrupted/);
  });

  it("what people and bots wrote sets its own direction", () => {
    expect(CHAT).toMatch(/className="n-said" dir="auto"/);
    expect(CHAT.match(/className="n-bubble"/g)?.length).toBe(CHAT.match(/className="n-bubble" dir="auto"/g)?.length);
  });
});
