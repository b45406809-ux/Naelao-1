import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { authorLabel } from "../../apps/shell/src/ui/chat/message-helpers";

// D22.W8: the chat keeps its decisions in pure modules, its work in one engine and its drawing in the panel.
const CHAT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps/shell/src/ui/chat");
const read = (file: string) => readFileSync(join(CHAT, file), "utf8");

describe("D22.W8 chat split", () => {
  it("the engine calls the pure send and run-stream seams instead of inlining their decisions", () => {
    const engine = read("useChatEngine.ts");
    for (const seam of ["@/lib/chat-send-plan", "@/lib/chat-run-stream"]) expect(engine, seam).toContain(`from "${seam}"`);
    for (const call of ["planDoneFrame(", "nextResumeStep(", "buildRunOptions(", "groupMentionOutcome("]) expect(engine, call).toContain(call);
  });

  it("the panel draws and does not talk to the run stream itself", () => {
    expect(read("ChatPanel.tsx")).not.toMatch(/EventSource|chat-run-stream|chat-send-plan/);
    expect(read("ChatPanel.tsx").split("\n").length).toBeLessThan(400);
  });

  it("authorLabel stays silent for the Space Assistant and the person typing", () => {
    expect(authorLabel({ role: "user", author_type: "user", author_id: "u1", content: "hi" } as never)).toBeNull();
    expect(authorLabel({ role: "assistant", agent_id: "launchpad-research-bot-v2", content: "x" } as never)).toBe("Research Bot");
    expect(authorLabel({ role: "assistant", author_type: "agent", author_id: "launchpad-scout-v1", content: "x" } as never)).toBe("Scout");
  });
});
