import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { authorLabel, consultThreadSummary, messagePreview, providerForModel } from "../../apps/shell/src/components/chat/chat-message-helpers";
import { isWorkspaceTab, workspaceTabIcon } from "../../apps/shell/src/components/chat/chat-workspace-tabs";

// D22.W8: Chat.tsx is split into chat/ modules with no behaviour change. The pure helpers moved out of the
// component must keep their behaviour; Chat.tsx must import each extracted module (no duplicate copies).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPONENTS = join(ROOT, "apps/shell/src/components");
const CHAT = readFileSync(join(COMPONENTS, "Chat.tsx"), "utf8");
const MODULES = [
  "chat/LiveHeaderModelPicker.tsx",
  "chat/PersistedActivitySequence.tsx",
  "chat/chat-message-helpers.tsx",
  "chat/chat-workspace-tabs.tsx",
];

describe("D22.W8 Chat.tsx split", () => {
  it("moves each extracted block into its own chat/ module", () => {
    for (const module of MODULES) expect(existsSync(join(COMPONENTS, module)), module).toBe(true);
  });

  it("Chat.tsx imports the extracted modules and no longer defines their functions", () => {
    for (const module of MODULES) expect(CHAT, module).toContain(`from "./${module.replace(/\.tsx$/, "")}"`);
    expect(CHAT).not.toMatch(/^function (LiveHeaderModelPicker|PersistedActivitySequence|authorLabel|messagePreview|providerForModel|consultThreadSummary|renderUserMessage|workspaceTabIcon|isWorkspaceTab)\(/m);
  });

  it("Chat.tsx calls the pure send, run-stream and group-publish seams instead of inlining their decisions", () => {
    for (const seam of ["@/lib/chat-send-plan", "@/lib/chat-run-stream", "@/lib/group-publish-flow"]) expect(CHAT, seam).toContain(`from "${seam}"`);
    expect(CHAT).toContain("planDoneFrame(");
    expect(CHAT).toContain("nextResumeStep(");
    expect(CHAT).toContain("buildRunOptions(");
    expect(CHAT).toContain("groupMentionOutcome(");
    expect(CHAT).not.toContain("Message posted. No bot was available to answer it.");
  });

  it("keeps Chat.tsx well below its pre-split 3,288 lines", () => {
    expect(CHAT.split("\n").length).toBeLessThan(3150);
  });

  it("authorLabel stays silent for the Space Assistant and the person typing", () => {
    expect(authorLabel({ role: "user", author_type: "user", author_id: "u1", content: "hi" } as never)).toBeNull();
    expect(authorLabel({ role: "assistant", agent_id: "launchpad-research-bot-v2", content: "x" } as never)).toBe("Research Bot");
    expect(authorLabel({ role: "assistant", author_type: "agent", author_id: "launchpad-scout-v1", content: "x" } as never)).toBe("Scout");
  });

  it("messagePreview collapses whitespace and truncates at 86 characters", () => {
    expect(messagePreview({ content: "  a \n b  " } as never)).toBe("a b");
    expect(messagePreview({ content: "   " } as never)).toBe("Empty message");
    const long = messagePreview({ content: "x".repeat(200) } as never);
    expect(long.length).toBe(84);
    expect(long.endsWith("…")).toBe(true);
  });

  it("providerForModel title-cases the provider prefix", () => {
    expect(providerForModel("z-ai/glm-5.3-flash")).toBe("Z Ai");
    expect(providerForModel("plain")).toBe("Plain");
  });

  it("consultThreadSummary maps a consulted thread into a sub-agent summary", () => {
    const summary = consultThreadSummary("space-1", { thread_id: "t1", title: "T", session_id: null } as never);
    expect(summary).toMatchObject({ id: "t1", space_id: "space-1", thread_kind: "sub_agent", status: "active", session_id: null });
  });

  it("workspace tab guards accept built-in tabs and canvas tabs only", () => {
    expect(isWorkspaceTab("stats")).toBe(true);
    expect(isWorkspaceTab("canvas:abc")).toBe(true);
    expect(isWorkspaceTab("nope")).toBe(false);
    expect(isWorkspaceTab(3)).toBe(false);
    expect(workspaceTabIcon("canvas:abc")).toBe("◫");
    expect(workspaceTabIcon("stats")).toBe("∿");
  });
});
