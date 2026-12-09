import { describe, expect, it, vi } from "vitest";
import shellCompatCorpus from "../../../../tests/fixtures/shell-compat/cases.json";
import { ScriptToolSurface, workerAnswers } from "./tool-surface.js";
import { workspacePrefix } from "./types.js";
import type { ScriptEngineEnv } from "./types.js";

function memoryBucket() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    get: vi.fn(async (key: string) => {
      const data = objects.get(key);
      return data ? { size: data.byteLength, customMetadata: {}, arrayBuffer: async () => data.slice().buffer, text: async () => new TextDecoder().decode(data) } : null;
    }),
    head: vi.fn(async (key: string) => (objects.has(key) ? { customMetadata: {}, etag: "e" + objects.get(key)!.byteLength } : null)),
    put: vi.fn(async (key: string, value: Uint8Array | string) => { objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value); return { etag: "e" }; }),
    list: vi.fn(async ({ prefix }: { prefix: string }) => ({ objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key, size: objects.get(key)!.byteLength })), truncated: false })),
    delete: vi.fn(async (key: string) => { objects.delete(key); }),
  } as unknown as R2Bucket;
}

describe("Bash tool with just-bash enabled", () => {
  it("keeps supported corpus commands on the active Tier 1 route without fallback receipts", async () => {
    type CompatCase = { id: string; command: string; files: Record<string, string>; stdout: string; exitCode: number };
    const cases = (shellCompatCorpus as { cases: CompatCase[] }).cases;
    const fallbackReceipts: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      const receipt = args.map(String).join(" ");
      if (receipt.startsWith("[shell] just-bash fallback")) fallbackReceipts.push(receipt);
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("unexpected network access in shell corpus fixture"); }) as typeof fetch;
    try {
      for (const item of cases) {
        const bucket = memoryBucket();
        const env = {
          scriptsBucket: bucket, spaceId: "space", agentId: "agent", tenantId: "tenant",
          justBashEnabled: true, airGappedOnly: true,
          withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation(),
        } as unknown as ScriptEngineEnv;
        const prefix = workspacePrefix(env);
        for (const [path, contents] of Object.entries(item.files)) {
          await bucket.put(`${prefix}${path}`, new TextEncoder().encode(contents));
        }
        const result = await new ScriptToolSurface(env, ["code-exec"]).run("Bash", { commands: item.command });
        if (item.exitCode === 0) {
          expect(result, item.id).toMatchObject({ ok: true, output: { stdout: item.stdout, shell: "just-bash" } });
        } else {
          expect(result, item.id).toMatchObject({ ok: false, tier: 1, actual_tier: 1 });
        }
      }
    } finally {
      console.warn = originalWarn;
      globalThis.fetch = originalFetch;
    }
    expect(fallbackReceipts).toEqual([]);
  });

  it("lets heredocs through the legacy pre-checks to the interpreter", async () => {
    const env = { scriptsBucket: memoryBucket(), spaceId: "space", agentId: "agent", tenantId: "tenant", justBashEnabled: true,
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const surface = new ScriptToolSurface(env, ["code-exec"]);
    const result = await surface.run("Bash", { commands: "mkdir -p artifacts && cat > artifacts/c.yaml << 'EOF'\napp:\n  port: 8080\nEOF\nyq '.app.port' artifacts/c.yaml" });
    expect(result).toMatchObject({ ok: true, output: { stdout: "8080\n", shell: "just-bash" } });
  });

  it("keeps cwd and exported variables within one host-created run", async () => {
    const bucket = memoryBucket();
    const runId = "run-shell-state-a";
    const env = { scriptsBucket: bucket, spaceId: "space", projectId: "project", agentId: "agent", tenantId: "tenant",
      runId, tierOneShellState: { runId, cwd: "/workspace", environment: {} }, justBashEnabled: true,
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const prefix = workspacePrefix(env);
    await bucket.put(`${prefix}sub/.keep`, new TextEncoder().encode("seed"));
    const surface = new ScriptToolSurface(env, ["code-exec"]);

    await expect(surface.run("Bash", { commands: "cd sub && export NAELAO_RUN_VALUE=continued" })).resolves.toMatchObject({ ok: true });
    await expect(surface.run("Bash", { commands: "pwd && printf '%s\\n' \"$NAELAO_RUN_VALUE\"" }))
      .resolves.toMatchObject({ ok: true, output: { stdout: "/workspace/sub\ncontinued\n" } });

    const otherRunId = "run-shell-state-b";
    const otherEnv = { scriptsBucket: memoryBucket(), spaceId: "space", projectId: "project", agentId: "agent", tenantId: "tenant",
      runId: otherRunId, tierOneShellState: { runId: otherRunId, cwd: "/workspace", environment: {} }, justBashEnabled: true,
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    await expect(new ScriptToolSurface(otherEnv, ["code-exec"]).run("Bash", {
      commands: "pwd && printf '%s\\n' \"$NAELAO_RUN_VALUE\"",
    })).resolves.toMatchObject({ ok: true, output: { stdout: "/workspace\n\n" } });
  });

  it("keeps rejecting heredocs with the flag off", async () => {
    const env = { scriptsBucket: memoryBucket(), spaceId: "space", agentId: "agent", tenantId: "tenant" } as unknown as ScriptEngineEnv;
    const result = await new ScriptToolSurface(env, []).run("Bash", { commands: "cat > a << 'EOF'\nx\nEOF" });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("unsupported_shell_operator") });
  });

  it("finds the worker's answer inside a delegation receipt", () => {
    const receipt = { status: "completed", tasks: [{ id: "t1", state: { status: "completed", result: { id: "w", ok: true, output: { final_answer: "42\n4\n7\n1" } } } }] };
    expect(workerAnswers(receipt)).toEqual(["42\n4\n7\n1"]);
    expect(workerAnswers({ result: { id: "w", ok: true, output: "done" } })).toEqual(["done"]);
    expect(workerAnswers({ id: "x", executionMs: 5 })).toEqual([]);
  });

  it("exempts only the planner's read-only tools from approval", () => {
    const env = {} as unknown as ScriptEngineEnv;
    const planner = new ScriptToolSurface(env, ["code-exec", "goal-planner"], { plannerScope: "space" });
    const worker = new ScriptToolSurface(env, ["code-exec"]);
    for (const name of ["Read", "Glob", "Grep", "Discover"]) expect(planner.isPlannerReadOnlyOperation(name)).toBe(true);
    for (const name of ["Delegate", "Naelao", "Bash", "Write"]) expect(planner.isPlannerReadOnlyOperation(name)).toBe(false);
    expect(worker.isPlannerReadOnlyOperation("Read")).toBe(false);
  });

  it("gives planners typed read, discovery and coordination tools instead of a shell (NPR8)", async () => {
    const env = { scriptsBucket: memoryBucket(), spaceId: "space", agentId: "agent", tenantId: "tenant", justBashEnabled: true,
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const writer = new ScriptToolSurface(env, ["code-exec"]);
    await writer.run("Bash", { commands: "mkdir -p docs && printf 'hello planner\\nsecond line\\n' > docs/notes.md && echo '{\"a\":{\"b\":7}}' > cfg.json" });
    const planner = new ScriptToolSurface(env, ["code-exec", "goal-planner"], { plannerScope: "space" });
    expect(planner.availableOperations()).not.toContain("Bash");
    await expect(planner.run("Read", { path: "docs/notes.md" })).resolves.toMatchObject({ ok: true, output: { content: expect.stringContaining("hello planner") } });
    await expect(planner.run("Read", { path: "cfg.json", query: ".a.b" })).resolves.toMatchObject({ ok: true, output: { result: "7\n" } });
    await expect(planner.run("Glob", { pattern: "*.md" })).resolves.toMatchObject({ ok: true, output: { files: ["docs/notes.md"] } });
    await expect(planner.run("Grep", { pattern: "second" })).resolves.toMatchObject({ ok: true, output: { matches: [expect.stringContaining("docs/notes.md:2:second line")] } });
    expect(JSON.stringify(await planner.run("Discover", { kind: "workers" }))).toContain("researcher");
    expect(JSON.stringify(await planner.run("Discover", { kind: "workers", id: "coder" }))).toContain("python3");
    expect(JSON.stringify(await planner.run("Naelao", { command: "workers list" }))).toContain("coder");
    await expect(planner.run("Naelao", { command: "workers list | head" })).resolves.toMatchObject({ ok: false });
    expect(planner.resolveOperationAlias("Bash", { commands: "naelao workers list" })).toEqual({ name: "Naelao", params: { command: "naelao workers list" } });
    expect(planner.resolveOperationAlias("Bash", { commands: "cat docs/notes.md" }).name).toBe("PlannerNoShell");
  });

});
