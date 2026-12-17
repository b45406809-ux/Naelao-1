import { describe, it, expect } from "vitest";
import {
  buildRunGoal,
  buildRunOptions,
  groupMentionOutcome,
  groupOnlyNotice,
  isSendBlocked,
  shouldPostToGroupOnly,
} from "./chat-send-plan";

// D22.W8: pure decisions lifted out of Chat.tsx send(). Behaviour must match the inline code it replaced.

describe("isSendBlocked", () => {
  it("allows text, an attachment or an inspected element, and never while a run is loading", () => {
    expect(isSendBlocked({ trimmed: "", uploadCount: 0, hasInspectedElement: false, isLoading: false })).toBe(true);
    expect(isSendBlocked({ trimmed: "hi", uploadCount: 0, hasInspectedElement: false, isLoading: false })).toBe(false);
    expect(isSendBlocked({ trimmed: "", uploadCount: 1, hasInspectedElement: false, isLoading: false })).toBe(false);
    expect(isSendBlocked({ trimmed: "", uploadCount: 0, hasInspectedElement: true, isLoading: false })).toBe(false);
    expect(isSendBlocked({ trimmed: "hi", uploadCount: 0, hasInspectedElement: false, isLoading: true })).toBe(true);
  });
});

describe("buildRunGoal", () => {
  it("returns the trimmed text unchanged when nothing is attached or inspected", () => {
    expect(buildRunGoal({ trimmed: "hello", sid: "s1", uploadNames: [], inspectedElement: null })).toBe("hello");
  });

  it("prefixes attachments with their workspace paths under the session", () => {
    expect(buildRunGoal({ trimmed: "read them", sid: "s1", uploadNames: ["a.txt", "b.md"], inspectedElement: null })).toBe(
      "Attached files (in the workspace, read with r2-workspace.read_file): uploads/s1/a.txt, uploads/s1/b.md\n\nread them",
    );
  });

  it("folds an inspected element in ahead of the attachments", () => {
    const goal = buildRunGoal({
      trimmed: "why",
      sid: "s1",
      uploadNames: [],
      inspectedElement: { tag: "button", selector: "#go", text: "Go" } as never,
    });
    expect(goal).toBe('Referring to this element in the preview: <button> matching "#go" with text "Go".\n\nwhy');
  });

  it("omits the text clause for an inspected element without text", () => {
    const goal = buildRunGoal({ trimmed: "x", sid: "s1", uploadNames: [], inspectedElement: { tag: "div", selector: ".a", text: "" } as never });
    expect(goal).toBe('Referring to this element in the preview: <div> matching ".a".\n\nx');
  });
});

describe("buildRunOptions", () => {
  const base = {
    modelIsExplicit: false,
    selectedModel: "m-1",
    selectedEffort: "medium",
    selectedSpeed: "standard",
    selectedReasoningLevel: null,
    selectedAgentId: null,
    projectId: undefined,
    uploadNames: [],
  } as const;

  it("omits the model unless the person chose one explicitly", () => {
    expect(buildRunOptions({ ...base })).toEqual({ effort: "medium", speed: "standard" });
    expect(buildRunOptions({ ...base, modelIsExplicit: true })).toMatchObject({ model: "m-1" });
  });

  it("adds reasoning, agent, bot id and upload names only when present", () => {
    expect(buildRunOptions({ ...base, selectedReasoningLevel: "high", selectedAgentId: "agent-x", projectId: "p1", uploadNames: ["a.txt"] })).toEqual({
      effort: "medium",
      speed: "standard",
      reasoningEffort: "high",
      agentDefinitionId: "agent-x",
      projectId: "p1",
      uploadNames: ["a.txt"],
    });
  });
});

describe("groupMentionOutcome", () => {
  it("reports when no bot was available", () => {
    expect(groupMentionOutcome([])).toEqual({ notice: "Message posted. No bot was available to answer it.", error: null });
  });

  it("reports an error when no bot replied at all", () => {
    expect(groupMentionOutcome([{ final_answer: null }, { final_answer: "" }])).toEqual({
      notice: null,
      error: "Message posted, but no bot returned a reply. Check approvals or try again.",
    });
  });

  it("reports a notice when only some bots replied", () => {
    expect(groupMentionOutcome([{ final_answer: "yes" }, { final_answer: null }])).toEqual({
      notice: "Some bots could not reply to this message.",
      error: null,
    });
  });

  it("reports nothing when every bot replied", () => {
    expect(groupMentionOutcome([{ final_answer: "yes" }])).toEqual({ notice: null, error: null });
  });
});

describe("shouldPostToGroupOnly", () => {
  const history = [{ role: "user", author_type: "user", author_id: "other" }];
  const input = { threadChatKind: "group", trimmed: "hi all", uploadCount: 0, hasInspectedElement: false, senderId: "me", mentionNames: ["helper"], history };

  it("posts to the people without running the bot when a group has other people and no mention", () => {
    expect(shouldPostToGroupOnly(input)).toBe(true);
  });

  it("runs the bot when it is mentioned", () => {
    expect(shouldPostToGroupOnly({ ...input, trimmed: "hey @helper" })).toBe(false);
  });

  it("never applies to owner chats, attachments or inspected elements", () => {
    expect(shouldPostToGroupOnly({ ...input, threadChatKind: "owner" })).toBe(false);
    expect(shouldPostToGroupOnly({ ...input, uploadCount: 1 })).toBe(false);
    expect(shouldPostToGroupOnly({ ...input, hasInspectedElement: true })).toBe(false);
    expect(shouldPostToGroupOnly({ ...input, trimmed: "" })).toBe(false);
  });
});

describe("groupOnlyNotice", () => {
  it("names the last mention, falling back to the bot", () => {
    expect(groupOnlyNotice(["A", "Helper"])).toBe("Sent to the group. Mention @Helper to get a reply from the bot.");
    expect(groupOnlyNotice([])).toBe("Sent to the group. Mention @bot to get a reply from the bot.");
  });
});
