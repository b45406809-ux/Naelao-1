import { describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";
import { reconstructPlanFromSteps, runScriptLoop } from "./loop.js";
import { buildRunDigest } from "./run-digest.js";
import { buildRunState } from "./run-state.js";
import { toolOutputKey, toolOutputReadBucket } from "./tool-output.js";
import { ScriptToolSurface } from "./tool-surface.js";
import { applyPlanOp } from "./prebuilt/plan.js";

const GLM = "openrouter/z-ai/glm-5.3-flash";
const EVIDENCE = {
  id: "z-ai/glm-5.3-flash", model: GLM, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
} as never;

function memoryEnv(extra: Record<string, unknown> = {}) {
  const values = new Map<string, { value: string; metadata: Record<string, string> }>();
  const bucket = {
    put: async (key: string, value: string, options: { customMetadata: Record<string, string> }) => { values.set(key, { value, metadata: options.customMetadata }); },
    get: async (key: string) => { const value = values.get(key); return value ? { customMetadata: value.metadata, text: async () => value.value } : null; },
    head: async (key: string) => { const value = values.get(key); return value ? { size: value.value.length, customMetadata: value.metadata } : null; },
    list: async () => ({ objects: [], truncated: false }),
  } as unknown as R2Bucket;
  const env = {
    tenantId: "t1", spaceId: "s1", projectId: "p1", agentId: "a1", runId: "r1", outputSessionId: "chat-1", platformSecret: "test-secret",
    scriptsBucket: bucket, scheduleToolOutputExpiry: async () => undefined, ...extra,
  };
  return { env, values };
}

describe("what a run keeps when its context is cleared", () => {
  it("shows context use, asks once it is nearly full, and carries the notes and the record past the clearing", async () => {
    const { env, values } = memoryEnv();
    const bodies: string[] = [];
    let call = 0, saved = false;
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body);
      bodies.push(body);
      call++;
      const save = !saved && body.includes("context_rule");
      if (save) saved = true;
      const args = save
        ? { name: "plan.save_state", params: { notes: "Chose supplier B; prices checked up to file 40." } }
        : { name: "files.read", params: { path: `f${call}` } };
      return Response.json({
        choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `call-${call}`, type: "function", function: { name: "run", arguments: JSON.stringify(args) } }] } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    });
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch,
      ctx: { spaceId: "s", model: GLM }, model: GLM, openRouterCapabilityEvidence: EVIDENCE, messageLayout: "append_only",
    } as never);
    const tools = {
      find: async () => [], availableOperations: () => ["files.read", "plan.save_state"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: async (name: string, params: Record<string, unknown>) => {
        if (name === "plan.save_state") applyPlanOp((env as never as { plan: never }).plan, name, params);
        return { ok: true, output: name === "files.read" ? `content of ${String(params["path"])} `.repeat(200) : { saved: true }, tier: 1 as const, duration_ms: 1, tokens_used: 0 };
      },
    };
    await runScriptLoop(env as never, tools as never, reasoner as never, [], { goal: "Read every file and report", maxSteps: 100, contextWindowTokens: 1_000_000 } as never);

    expect(reasoner.transcriptCompactions).toBeGreaterThan(0);
    const tails = bodies.map((body) => {
      const last = (JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages.at(-1)!.content;
      return JSON.parse(typeof last === "string" ? last : (last as Array<{ text: string }>)[0]!.text) as Record<string, any>;
    });
    expect(tails[0]!.context).toBeUndefined();
    expect(tails[1]!.context).toMatchObject({ limit_tokens: expect.any(Number), percent_full: expect.any(Number) });
    expect(tails[1]!.context_rule).toBeUndefined();
    const asked = tails.filter((tail) => tail.context_rule);
    expect(asked[0]!.context.percent_full).toBeGreaterThanOrEqual(75);
    // Asked again only for the next filling, not on every turn after the notes were saved.
    expect(tails[tails.indexOf(asked[0]!) + 1]!.context_rule).toBeUndefined();

    const cleared = tails.find((tail) => tail.run_context_note)!;
    expect(cleared.saved_state.notes).toBe("Chose supplier B; prices checked up to file 40.");
    expect(cleared.context_rule).toBeUndefined();
    const path = cleared.saved_state.record_path as string;
    expect(values.size).toBe(1);
    const record = await (await toolOutputReadBucket(env as never).get(toolOutputKey(env as never, path)))!.text();
    expect(record).toContain("Read every file and report");
    expect(record).toContain("Chose supplier B");
    expect(record).toContain("content of f1 ");
    // The stored copy is sealed.
    expect([...values.values()][0]!.value).not.toContain("supplier B");
  });

  it("keeps the run going when the record cannot be stored", async () => {
    const { env } = memoryEnv({ scheduleToolOutputExpiry: async () => { throw new Error("cache down"); } });
    const decide = vi.fn().mockResolvedValueOnce({ action: "run", name: "files.read", params: {} }).mockResolvedValue({ action: "answer", text: "Done." });
    const reasoner = { decide, contextUsage: { used_tokens: 60_000, limit_tokens: 64_000, times_cleared: 0 } };
    const tools = {
      find: async () => [], availableOperations: () => ["files.read"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: async () => ({ ok: true, output: "x", tier: 1 as const, duration_ms: 1, tokens_used: 0 }),
    };
    const result = await runScriptLoop(env as never, tools as never, reasoner as never, [], { goal: "g", maxSteps: 5 } as never);
    expect(result.result?.output).toBe("Done.");
    expect(result.notes.some((note) => note.includes("could not save the run record"))).toBe(true);
    // A run that has no save command is never told to use one, and no path is claimed.
    const input = decide.mock.calls[1]![0] as Record<string, unknown>;
    expect(input["saveStateDue"]).toBeUndefined();
    expect(input["savedState"]).toBeUndefined();
  });

  it("lets a planner, which has no shell or file tools, save its notes", async () => {
    const { env } = memoryEnv({ plan: { steps: [] } });
    const surface = new ScriptToolSurface(env as never, ["code-exec", "goal-planner", "plan"], { plannerScope: "project" });
    expect(surface.availableOperations()).toContain("plan.save_state");
    const result = await surface.run("Naelao", { command: `naelao plan.save_state {"notes":"It's chosen; next: write the summary (v2)"}` });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect((env as never as { plan: { notes?: string } }).plan.notes).toBe("It's chosen; next: write the summary (v2)");
  });

  it("restores the plan and notes a paused run wrote through a command, and ignores refused ones", () => {
    const state = reconstructPlanFromSteps([
      { name: "Bash", params: { commands: `naelao plan.open_edit {}` }, ok: true },
      { name: "Bash", params: { commands: `naelao plan.set {"steps":["Read","Write"]}` }, ok: true },
      { name: "Bash", params: { commands: `naelao plan.close_edit {}` }, ok: true },
      { name: "plan.start_step", params: { step: "s2-write" }, ok: false },
      { name: "Naelao", params: { command: `naelao plan.save_state {"notes":"half way"}` }, ok: true },
      { name: "Bash", params: { commands: "naelao op" }, ok: false },
    ]);
    expect(state.steps.map((step) => step.text)).toEqual(["Read", "Write"]);
    expect(state.notes).toBe("half way");
  });

  it("leaves the notes in the digest the next session reads", () => {
    const digest = buildRunDigest({
      goal: "g", ok: false, error: "out of time", sessionId: "s", at: new Date(0),
      trace: [{ phase: "run", name: "Bash", ok: true, params: { commands: `naelao plan.save_state {"notes":"left off at row 12"}` } }] as never,
    });
    expect(digest).toContain("Notes: left off at row 12");
  });

  it("bounds the record and drops picture bytes", () => {
    const text = buildRunState({
      goal: "g", at: new Date(0),
      steps: Array.from({ length: 400 }, (_, i) => ({ name: "Read", params: { path: `f${i}` }, ok: true, output: { image_base64: "QUFB".repeat(50), text: "y".repeat(5_000) } })),
    });
    expect(text.length).toBeLessThan(260_000);
    expect(text).not.toContain("QUFBQUFB");
    expect(text).toContain("f399");
  });
});
