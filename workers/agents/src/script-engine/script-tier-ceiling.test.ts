import { describe, expect, it, vi } from "vitest";
import { ScriptToolSurface } from "./tool-surface.js";
import type { ScriptEngineEnv } from "./types.js";

function memoryBucket() {
  const objects = new Map<string, string>();
  return {
    objects,
    async put(key: string, value: string | ArrayBuffer | ArrayBufferView) {
      objects.set(key, typeof value === "string" ? value : new TextDecoder().decode(value as ArrayBufferView));
      return {};
    },
    async get(key: string) {
      const value = objects.get(key);
      if (value === undefined) return null;
      const bytes = new TextEncoder().encode(value);
      return { size: bytes.byteLength, text: async () => value, arrayBuffer: async () => bytes.buffer };
    },
    async head(key: string) { return objects.has(key) ? {} : null; },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return { objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    },
    async delete(key: string) { objects.delete(key); },
  } as unknown as R2Bucket;
}

function env(maxTier: 2 | 6, scriptsBucket = memoryBucket()): ScriptEngineEnv {
  return { tenantId: "tenant", spaceId: "space", projectId: "project", agentId: "agent", maxTier, scriptsBucket };
}

describe("D08.M1.c execution tier ceiling", () => {
  it("refuses above-ceiling authoring, tier escalation on update, and running an existing script", async () => {
    const bucket = memoryBucket();
    const unrestricted = new ScriptToolSurface(env(6, bucket), []);
    await unrestricted.create({ name: "native-job", code: "export async function run(){ return 1 }", metadata: {
      description: "native build", domain: "container", requires_tier: 6,
    } });

    const restricted = new ScriptToolSurface(env(2, bucket), []);
    await expect(restricted.create({ name: "new-native", metadata: {
      description: "container task", domain: "container", requires_tier: 6,
    } })).rejects.toThrow("Tier 6 exceeds this project's execution ceiling (2)");
    await expect(restricted.update("native-job", { metadata: { requires_tier: 6 } }, "raise tier"))
      .rejects.toThrow("Tier 6 exceeds this project's execution ceiling (2)");
    await expect(restricted.update("native-job", { code: "export async function run(){ return 2 }" }, "edit code"))
      .rejects.toThrow("Tier 6 exceeds this project's execution ceiling (2)");
    await expect(restricted.run("native-job", {})).resolves.toMatchObject({
      ok: false,
      error: "Tier 6 exceeds this project's execution ceiling (2) for script.run('native-job').",
    });
  });

  it("blocks direct and xargs-wrapped container commands before any runner dispatch", async () => {
    const run = vi.fn(async (request: { tier: number }) => ({ ok: true, output: "stdout: 1", actual_tier: request.tier as 2 | 6 }));
    const tools = new ScriptToolSurface({ ...env(2), justBashEnabled: true, codeRunner: { run } }, ["code-exec"]);
    await expect(tools.run("Bash", { commands: "cargo build" })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("execution ceiling (2)"),
    });
    const xargsResult = await tools.run("Bash", { commands: "echo \"import os; os.system(\\\"id\\\")\" | xargs -I{} python3 -c \"{}\"" });
    expect(xargsResult.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    await expect(tools.run("code.execute_python", { code: "result = 1" })).resolves.toMatchObject({ ok: true, actual_tier: 2 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0].tier).toBe(2);
  });
});
