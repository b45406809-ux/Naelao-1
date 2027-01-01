import { describe, expect, it } from "vitest";
import type { AgentPolicy, DurableAgentTask, MemoryFact, Message, ThreadSummary } from "@/lib/api";
import {
  asksBeforeCommands, autonomyOf, autonomyPatch, briefCandidates, byDay, canStop, clockOf, decodeText, factKey, factSentence, filesFromChat, filterMemory, glimpse, helperInstructions, helperReady, isActive, mergeTasks, minutesOf, modelName, niceName, offered,
  presetChoices, resultText, sessionBots, sharedSessions, skillName, taskCalls, taskFiles, taskOutcome, taskRequests, teamwork, withCommandRule, words, workState, workTrees,
} from "./logic";

const task = (over: Partial<DurableAgentTask>) => ({ task_id: "t1", space_id: "s", session_id: "c", status: "complete", result: null, error: null, created_at: "2026-12-29T08:00:00Z", expires_at: "2099-01-01T00:00:00Z", ...over }) as DurableAgentTask;
const fact = (key: string, value: unknown) => ({ key, value, category: "fact", id: key }) as MemoryFact;

describe("bot settings", () => {
  it("reads how free a bot is and turns the command rule on and off", () => {
    const policy = { approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: ["Send"] } as unknown as AgentPolicy;
    expect([autonomyOf(policy), autonomyOf({ ...policy, auto_approved_actions: ["Read"] }), autonomyOf({ ...policy, approval_mode: "yolo" })]).toEqual(["always", "listed", "granted"]);
    expect(autonomyPatch("always", ["Read"])).toEqual({ approval_mode: "always_ask", auto_approved_actions: [] });
    expect(asksBeforeCommands(policy)).toBe(false);
    expect(withCommandRule(policy, true)).toEqual(["Send", "Bash"]);
    expect(withCommandRule({ ...policy, ask_before_actions: ["Send", "Bash"] }, false)).toEqual(["Send"]);
  });
  it("splits lists people type", () => expect(words("Send, Pay\nSend,, ")).toEqual(["Send", "Pay"]));
  it("never offers more access than was asked for", () => {
    expect(presetChoices("shared_files")).not.toContain("full");
    expect(presetChoices("read_only")).toEqual(["read_only"]);
  });
  it("makes fact keys the server accepts", () => {
    for (const label of ["Café hours", "24h key box", "!!!x", "a".repeat(200), "9".repeat(200)]) expect(factKey(label)).toMatch(/^[a-z][a-z0-9_.:-]{0,95}$/);
    expect(factKey("  ")).toBe("");
  });
});

describe("sessions", () => {
  it("sorts sessions into days", () => {
    const now = new Date(2026, 11, 29, 12);
    const at = (day: number) => ({ updated_at: new Date(2026, 11, day, 9).toISOString() });
    expect(byDay([at(29), at(28), at(3), at(2)], now).map((day) => [day.label, day.items.length])).toEqual([["Today", 1], ["Yesterday", 1], ["Earlier", 2]]);
    expect(byDay([], now)).toEqual([]);
  });
  it("lists each bot once, the leading one first", () => {
    expect(sessionBots({ project_id: "a", group_host_bot_id: "b", viewer_group_bot_ids: ["c"], bot_group_members: [{ bot_id: "a" }, { bot_id: "d" }] } as unknown as ThreadSummary)).toEqual(["c", "b", "a", "d"]);
    expect(sessionBots({ project_id: null } as unknown as ThreadSummary)).toEqual([]);
  });
  it("drops old shared sessions once old sharing is off", () => {
    const threads = [{ id: "new", bot_group_members: [{ bot_id: "a" }] }, { id: "old", group_project_ids: ["a", "b"] }, { id: "plain" }] as unknown as ThreadSummary[];
    expect(sharedSessions(threads, false).map((one) => one.id)).toEqual(["new", "old"]);
    expect(sharedSessions(threads, true).map((one) => one.id)).toEqual(["new"]);
  });
});

describe("memory, skills and models", () => {
  it("searches keys and values", () => {
    const all = [fact("quote_format", "One page"), fact("crew", { size: 4 })];
    expect(filterMemory(all, "PAGE")).toEqual([all[0]]);
    expect(filterMemory(all, "size")).toEqual([all[1]]);
    expect(filterMemory(all, " ")).toHaveLength(2);
  });
  it("turns stored names into words", () => {
    expect(factSentence({ entity: "harbor Dental", relation: "is_cleaned_on", attribute: "Fridays" })).toBe("Harbor Dental is cleaned on Fridays");
    expect(skillName("weekly-quote_pack")).toBe("Weekly quote pack");
    expect(modelName("openrouter/z-ai/glm-5.3-flash")).toBe("Glm 5.3 flash");
    expect(niceName("out/tender-brief_v2.md")).toBe("Tender brief v2");
  });
  it("round-trips quiet hours", () => { expect(clockOf(1320)).toBe("22:00"); expect(minutesOf("07:05")).toBe(425); });
  it("never offers a Cloudflare model", () => {
    expect(["openrouter/cloudflare/x", "@cf/meta/llama", "cloudflare/y"].some(offered)).toBe(false);
    expect(offered("openrouter/z-ai/glm-5.3-flash")).toBe(true);
  });
});

describe("brief", () => {
  const file = (path: string, uploaded: string) => ({ path, size: 1, uploaded });
  it("takes the newest file and skips hidden ones", () => {
    expect(briefCandidates([file("a.md", "2026-12-01T00:00:00Z"), file(".naelao/state.json", "2026-12-09T00:00:00Z"), file("b.md", "2026-12-05T00:00:00Z")]).map((one) => one.path)).toEqual(["b.md", "a.md"]);
  });
  it("reads text and refuses bytes that are not text", () => {
    expect(decodeText({ content: "hi" })).toBe("hi");
    expect(decodeText({ content: btoa("hi"), encoding: "base64" })).toBe("hi");
    expect(decodeText({ content: btoa("\xff\xfe\x00"), encoding: "base64" })).toBeNull();
    expect(decodeText({})).toBeNull();
  });
  it("shows the first plain words, without headings or tables", () => expect(glimpse("# Quote\n\nFive **nights** a week.\n\n| a | b |\n|---|---|\n- Supplies included")).toBe("Five nights a week. Supplies included"));
  it("finds what the bot handed over in the chat, once each", () => {
    const messages = [
      { id: "1", role: "assistant", content: "", created_at: "2026-12-01", metadata: { created_artifacts: [{ artifact_id: "a", filename: "old.md", content_type: "text/markdown" }] } },
      { id: "2", role: "assistant", content: "", created_at: "2026-12-02", metadata: { widget_events: [{ version: 1, type: "artifact.created", data: { artifact_id: "b", filename: "new.md" } }, { version: 1, type: "other", data: {} }], created_artifacts: [{ artifact_id: "b", filename: "new.md" }] } },
    ] as unknown as Message[];
    expect(filesFromChat(messages).map((one) => one.id)).toEqual(["b", "a"]);
  });
});

describe("tasks", () => {
  it("knows what is still open and what can be stopped", () => {
    expect(["processing", "queued", "awaiting_approval", "interrupted"].every(isActive)).toBe(true);
    expect(["complete", "failed", "cancelled"].some(isActive)).toBe(false);
    expect(canStop("complete")).toBe(false);
    expect(workState("some_new_state")).toEqual({ ring: "waiting", label: "Some new state" });
  });
  it("pulls the outcome, questions, files and steps out of a stored result", () => {
    const result = { final_answer: "Quote sent", pending_question: { question_id: "q1", question: "Which day?", options: ["Mon", 3] }, created_artifacts: [{ artifact_id: "a1", filename: "quote.md" }, { artifact_id: "bad id", filename: "x" }], host_actions: [{ sequence: 1, tool_name: "Read", call_status: "succeeded" }, { sequence: 2, tool_name: "Read", call_status: "running" }] };
    expect(taskOutcome(task({ result }))).toBe("Quote sent");
    expect(taskOutcome(task({ result, error: "No credits" }))).toBe("No credits");
    expect(taskRequests(task({ result }))).toMatchObject([{ approval_id: "q1", question: "Which day?", options: ["Mon"] }]);
    expect(taskFiles(task({ result }))).toEqual([{ id: "a1", name: "quote.md" }]);
    expect(taskCalls(task({ result }))).toEqual([{ key: "1:Read", name: "Read", ok: true }]);
    expect([taskRequests, taskFiles, taskCalls].flatMap((read) => read(task({ result: "text" })) as unknown[])).toEqual([]);
  });
  it("keeps newer news when pages overlap and drops expired work", () => {
    const merged = mergeTasks([task({ status: "processing" }), task({ task_id: "gone", expires_at: "2020-01-01T00:00:00Z" })], [task({}), task({ task_id: "t2", created_at: "2026-12-29T09:00:00Z" })]);
    expect(merged.map((one) => [one.task_id, one.status])).toEqual([["t2", "complete"], ["t1", "complete"]]);
  });
  it("sums up split work in one line", () => {
    expect(teamwork(task({}))).toBe("");
    expect(teamwork({ coordination_summary: { graph_count: 1, task_count: 3, statuses: { pending: 0, running: 1, completed: 2, failed: 0 }, escalation_count: 0, fixer_count: 0 } } as unknown as DurableAgentTask)).toBe("Split into 3 parts: 2 done, 1 running");
  });
});

describe("helpers", () => {
  const draft = { name: "Checker", job: "", instructions: " Check it ", guided: false, expertise: "e", audience: "a", workflow: "w", limits: "" };
  it("needs every guided answer", () => { expect(helperReady(draft)).toBe(true); expect(helperReady({ ...draft, guided: true })).toBe(false); expect(helperReady({ ...draft, guided: true, limits: "l" })).toBe(true); });
  it("builds instructions with the fixed safety lines", () => { expect(helperInstructions(draft)).toBe("Check it"); expect(helperInstructions({ ...draft, guided: true, limits: "l" })).toContain("ask before taking actions"); });
  it("reads a result in any shape", () => { expect(resultText('{"summary":"All good"}')).toBe("All good"); expect(resultText("plain")).toBe("plain"); expect(resultText('{"x":1}')).toMatch(/^Finished/); expect(resultText(null)).toBe(""); });
});

describe("the tree of who is working", () => {
  const one = (id: string, parent: string, status = "running", at = id) => ({ id, parent_run_id: parent, goal: `goal ${id}`, status, progress_note: null, created_at: at, updated_at: at });

  it("hangs a worker's own helpers under it and everyone else under their planner turn, newest turn first", () => {
    const trees = workTrees([one("w2", "run1", "completed"), one("w1", "run1", "completed"), one("child", "w1", "completed"), one("later", "run2", "running", "z")], []);
    expect(trees.map((tree) => [tree.runId, tree.status])).toEqual([["run2", "running"], ["run1", "completed"]]);
    expect(trees[1]!.nodes.map((node) => node.id)).toEqual(["w1", "w2"]);
    expect(trees[1]!.nodes[0]!.children.map((node) => node.id)).toEqual(["child"]);
  });

  it("names planned steps, says what each waits for and shows the ones not started yet", () => {
    const goal = { id: "g", tasks: [{ id: "t1", title: "Read", status: "running", dependencies: [], workerId: "g:t1" }, { id: "t2", title: "Write", status: "pending", dependencies: ["t1"] }] };
    const [tree] = workTrees([one("g:t1", "run1")], [goal as never]);
    expect(tree!.nodes.map((node) => [node.title, node.after, node.helper !== null])).toEqual([["Read", [], true], ["Write", ["Read"], false]]);
  });
});

it("draws a finished worker as finished, in icon and words alike", () => {
  expect(workState("done")).toMatchObject({ ring: "done", label: workState("completed").label });
  expect(workState("terminated").ring).toBe("failed");
  const [tree] = workTrees([{ id: "w", parent_run_id: "run", goal: "Researcher: prices", role: "Researcher", status: "done", progress_note: "done", created_at: "a" } as never],
    [{ id: "g", tasks: [{ id: "t", workerId: "w", title: "Find prices", status: "completed", dependencies: [] }], fixers: {}, escalations: [], messages: [] } as never]);
  expect(tree!.nodes[0]).toMatchObject({ title: "Researcher: Find prices", note: "" });
});
