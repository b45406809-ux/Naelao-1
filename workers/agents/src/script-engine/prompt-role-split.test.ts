import { describe, expect, it } from "vitest";
import { composeUniversalPrompt, defaultManifest } from "./prompt-assembly.js";
import { composeSystemPrompt } from "./reasoner.js";
import { PLANNER_TOOL_NAMES } from "./planner-first.js";

// W1 close-out Step 1: the planner protocol is planner-only. A worker prompt must not tell the worker it
// plans, delegates, or has the Naelao tool, because a worker has none of those tools.

/** Production order: reasoner.ts passes DECISION_INSTRUCTIONS (via composeSystemPrompt with no business) as the protocol. */
const build = (planner: boolean) => composeUniversalPrompt({
  manifest: defaultManifest(planner ? "planner" : "worker"),
  planner,
  protocol: composeSystemPrompt(undefined),
});

// Source protocol text is hard-wrapped, so sentences can span a newline in the prompt. Compare on single spaces.
const flat = (text: string) => text.replace(/\s+/g, " ");
const planner = flat(build(true));
const worker = flat(build(false));

// The tools a worker is offered (see the worker surface in d06-tool-choice-fixture.test.ts).
const WORKER_TOOLS = ["Bash", "AskUser", "Read", "Edit", "Glob", "Grep"];
// Every decision-tool name the prompt could mention. Anything outside WORKER_TOOLS is a planner-only tool.
const TOOL_VOCABULARY = [...new Set([...PLANNER_TOOL_NAMES, ...WORKER_TOOLS, "Write"])];

describe("planner and worker prompts are split by role (W1 close-out Step 1)", () => {
  it("the planner prompt carries the planner protocol", () => {
    // The raw constant is not a substring: composeUniversalPrompt XML-escapes its layers (<JSON> becomes &lt;JSON&gt;).
    expect(planner).toContain("Every user request begins with a planning decision.");
    expect(planner).toContain("Routing rules for project and worker requests are exact.");
  });

  it("the worker prompt does not carry the planner protocol", () => {
    expect(worker).not.toContain("planning decision");
    expect(worker).not.toContain("Your tools are");
    expect(worker).not.toContain("Delegate");
    expect(worker).not.toContain("Naelao tool");
  });

  it("the worker prompt carries the short worker protocol", () => {
    expect(worker).toContain("You are a worker. Act directly with your tools on the assigned task.");
    expect(worker).toContain("Use AskUser only when the assigned task itself is missing a detail you cannot find.");
    expect(worker).toContain("Do not delegate or plan.");
  });

  it("the worker prompt names only worker tools", () => {
    const mentioned = TOOL_VOCABULARY.filter((name) => new RegExp(`\\b${name}\\b`).test(worker));
    const plannerOnly = mentioned.filter((name) => !WORKER_TOOLS.includes(name));
    expect(plannerOnly).toEqual([]);
  });

  it("the kernel uses the direct-read line and no longer says 'Search before reading broadly.' in either prompt", () => {
    for (const prompt of [planner, worker]) {
      expect(prompt).toContain("Read a known path directly; search only when you do not know where something is.");
      expect(prompt).not.toContain("Search before reading broadly.");
    }
  });

  it("the planner prompt tells the planner to delegate large but clear requests before inspecting", () => {
    expect(planner).toContain("A request with several deliverables, many files or steps, or research plus writing is large.");
    expect(planner).toContain("make your first call Delegate (one coherent outcome)");
    expect(planner).toContain("Do not inspect the workspace first; the worker inspects.");
    expect(planner).toContain("A large request is not ambiguous.");
  });

  it("the planner prompt narrows AskUser to missing detail, destructive actions, and person-only decisions", () => {
    expect(planner).toContain("Use AskUser only when a detail the work needs is missing, the action is destructive, or only the person can decide.");
    expect(planner).toContain("AskUser tool");
  });

  it("the planner prompt says Show needs the data in hand, and the worker prompt does not", () => {
    expect(planner).toContain("Show needs the data in hand. If the data is not in the request, fetch it first (Delegate or the Naelao tool), then Show.");
    expect(worker).not.toContain("Show needs the data in hand");
  });

  it("the planner-only coordination lines stay with the planner", () => {
    expect(planner).toContain("Use agent.list_workers before agent.steer");
    expect(worker).not.toContain("agent.steer");
    expect(worker).not.toContain("agent.list_workers");
    expect(worker).not.toContain("Space and Project assistant conversations");
  });

  it("neither role is told to ask the person to confirm a request they already made (D-085)", () => {
    for (const text of [planner, worker]) {
      expect(text).not.toContain("you MUST use AskUser");
      expect(text).toContain("Never use AskUser to ask the person to confirm or approve what they already asked you to do");
    }
  });
});
