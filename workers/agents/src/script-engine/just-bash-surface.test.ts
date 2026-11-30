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
});
