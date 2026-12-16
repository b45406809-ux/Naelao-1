import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D22.W5 / D22.M2.1: the message list is a log landmark; streaming deltas are not announced; a polite status
// announces completed replies; user and streaming bubbles carry dir="auto".
// Source-level checks on Chat.tsx (the component is too large to mount in a unit test); the browser pass is
// the T2 axe/NVDA checklist recorded per release.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHAT = readFileSync(join(ROOT, "apps/shell/src/components/Chat.tsx"), "utf8");

describe("D22.W5 chat live region", () => {
  it("the message list is role=log with streaming live updates turned off", () => {
    const LIST = readFileSync(join(ROOT, "apps/shell/src/components/chat/ChatMessageList.tsx"), "utf8");
    const list = /<div ref=\{ref\}[^>]*>/.exec(LIST);
    expect(list).not.toBeNull();
    expect(list![0]).toMatch(/role="log"/);
    expect(list![0]).toMatch(/aria-live="off"/);
    expect(list![0]).not.toMatch(/aria-live="polite"/);
  });

  it("a polite status region announces a completed reply", () => {
    expect(CHAT).toMatch(/role="status"\s+aria-live="polite"[^>]*data-testid="chat-reply-announcer"/);
    expect(CHAT).toMatch(/Reply ready\./);
  });

  it("the announcement is driven by the loading transition from busy to idle", () => {
    expect(CHAT).toMatch(/const \[replyAnnouncement, setReplyAnnouncement\] = React\.useState\(""\)/);
    expect(CHAT).toMatch(/wasLoadingRef\.current && !isLoading/);
  });

  it("user and streaming bubbles set dir=auto", () => {
    expect(CHAT).toMatch(/className="bubble user" dir="auto"/);
    expect(CHAT).toMatch(/className="bubble streaming-bubble" dir="auto"/);
  });
});
