import { describe, expect, it, vi } from "vitest";
import { ScriptToolSurface } from "./tool-surface.js";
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
  it("lets heredocs through the legacy pre-checks to the interpreter", async () => {
    const env = { scriptsBucket: memoryBucket(), spaceId: "space", agentId: "agent", tenantId: "tenant", justBashEnabled: true,
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const surface = new ScriptToolSurface(env, ["code-exec"]);
    const result = await surface.run("Bash", { commands: "mkdir -p artifacts && cat > artifacts/c.yaml << 'EOF'\napp:\n  port: 8080\nEOF\nyq '.app.port' artifacts/c.yaml" });
    expect(result).toMatchObject({ ok: true, output: { stdout: "8080\n", shell: "just-bash" } });
  });

  it("keeps rejecting heredocs with the flag off", async () => {
    const env = { scriptsBucket: memoryBucket(), spaceId: "space", agentId: "agent", tenantId: "tenant" } as unknown as ScriptEngineEnv;
    const result = await new ScriptToolSurface(env, []).run("Bash", { commands: "cat > a << 'EOF'\nx\nEOF" });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("unsupported_shell_operator") });
  });

  it("gives planners a read-only shell plus the worker roster, tools and skills commands", async () => {
    const env = { scriptsBucket: memoryBucket(), spaceId: "space", agentId: "agent", tenantId: "tenant", justBashEnabled: true,
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation() } as unknown as ScriptEngineEnv;
    const writer = new ScriptToolSurface(env, ["code-exec"]);
    await writer.run("Bash", { commands: "printf 'alpha 1\\nbeta 2\\n' > notes.txt; printf '{\"a\":1}\\n' > notes.json" });
    const planner = new ScriptToolSurface(env, ["code-exec", "goal-planner"], { plannerScope: "space" });
    await expect(planner.run("Bash", { commands: "cat notes.txt | wc -w" })).resolves.toMatchObject({ ok: true, output: { stdout: "4\n" } });
    for (const command of [
      "ls .", "tree .", "grep alpha notes.txt", "rg alpha notes.txt", "head -n 1 notes.txt", "tail -n 1 notes.txt",
      "wc -l notes.txt", "jq -r .a notes.json", "yq -r .a notes.json",
      "diff notes.txt notes.txt", "sort notes.txt", "uniq notes.txt", "cut -d ' ' -f 1 notes.txt",
    ]) {
      await expect(planner.run("Bash", { commands: command }), command).resolves.toMatchObject({ ok: true, output: { shell: "just-bash" } });
    }
    const found = await planner.run("Bash", { commands: "find . -name notes.txt" });
    expect(found).toMatchObject({ ok: true });
    expect(String((found as { output?: { stdout?: string } }).output?.stdout).trim()).toBe("./notes.txt");
    await expect(planner.run("Bash", { commands: "echo x > other.txt" })).resolves.toMatchObject({ ok: false });
    for (const command of [
      "python3 -c 'print(1)'", "node -e 'console.log(1)'", "curl https://example.com", "sqlite3 db.sqlite 'select 1'",
      "env python3 -c 'print(1)'", "timeout 1 python3 -c 'print(1)'", "find . -exec python3 -c 'print(1)' \\;",
      "CMD=python3; find . -exec \"$CMD\" -c 'print(1)' \\;", "yq -i '.a=2' notes.json",
    ]) {
      await expect(planner.run("Bash", { commands: command }), command).resolves.toMatchObject({ ok: false });
    }
    await expect(planner.run("Read", { path: "notes.txt" })).resolves.toMatchObject({ ok: false });
    await expect(planner.run("Bash", { commands: "cat notes.txt > copied.txt" })).resolves.toMatchObject({ ok: false });
    const list = await planner.run("Bash", { commands: "naelao workers list" });
    expect(JSON.stringify(list)).toContain("researcher");
    const show = await planner.run("Bash", { commands: "naelao workers show coder" });
    expect(JSON.stringify(show)).toContain("python3");
    const tools = await planner.run("Bash", { commands: "naelao tools search run a shell command" });
    expect(tools).toMatchObject({ ok: true });
  });
});
