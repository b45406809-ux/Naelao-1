import { describe, expect, it, vi } from "vitest";
import { codeExec } from "./code-exec.js";
import { buildCodeRunner, type WorkerLoaderBinding, type WorkerLoaderModuleConfig } from "../code-runner.js";

describe("code.run_js admission", () => {
  it("sets a 30 second default wall ceiling and honors a shorter timeout", async () => {
    const run = vi.fn(async () => ({ ok: true, output: { result: 42 }, tier: 2, actual_tier: 2, engine: "isolate", duration_ms: 1, tokens_used: 0 }));
    const ctx = { env: { tenantId: "tenant", spaceId: "space", agentId: "agent", maxTier: 2, codeRunner: { run } }, run: async () => undefined };
    await codeExec.operations["code.run_js"]({ code: "export async function run() { return 42; }" }, ctx as never);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ tier: 2, limits: { wallMs: 30_000 } });
    await codeExec.operations["code.run_js"]({ code: "export async function run() { return 42; }", timeout: 2 }, ctx as never);
    expect(run.mock.calls[1]?.[0]).toMatchObject({ limits: { wallMs: 2_000 } });
  });

  it("rejects ambient network requests and invalid timeouts before dispatch", async () => {
    const run = vi.fn();
    const ctx = { env: { tenantId: "tenant", spaceId: "space", agentId: "agent", maxTier: 2, codeRunner: { run } }, run: async () => undefined };
    await expect(codeExec.operations["code.run_js"]({ code: "export async function run() { return fetch('https://example.com'); }" }, ctx as never)).rejects.toThrow("reserved_network_access");
    for (const timeout of [0, -1, 31, Infinity, "1"]) {
      await expect(codeExec.operations["code.run_js"]({ code: "export async function run() { return 1; }", timeout }, ctx as never)).rejects.toThrow("javascript_timeout_invalid");
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("kills a hung isolate at the requested run_js deadline", async () => {
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    const loader = { get: () => ({ getEntrypoint: () => ({ fetch }) }) } as unknown as WorkerLoaderBinding;
    const ctx = { env: { tenantId: "tenant", spaceId: "space", agentId: "agent", maxTier: 2,
      codeRunner: buildCodeRunner({ loader, isolateTimeoutMs: 5_000 }) }, run: async () => undefined };
    await expect(codeExec.operations["code.run_js"]({ code: "export async function run() { while (true) {} }", timeout: 1 }, ctx as never)).rejects.toThrow("code_cancelled_or_timed_out");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("loads a fresh module with outbound networking disabled and no raw host secrets", async () => {
    const configs: WorkerLoaderModuleConfig[] = [];
    const loader: WorkerLoaderBinding = {
      get: (_id, factory) => ({ getEntrypoint: () => ({ fetch: async () => {
        configs.push(await factory());
        return Response.json({ ok: true, result: 42 });
      } }) as unknown as Fetcher }),
    };
    const ctx = { env: { tenantId: "tenant", spaceId: "space", agentId: "agent", maxTier: 2,
      codeRunner: buildCodeRunner({ loader }) }, run: async () => undefined };
    await codeExec.operations["code.run_js"]({ code: "export async function run() { return 42; }" }, ctx as never);
    expect(configs).toHaveLength(1);
    expect(configs[0]?.globalOutbound).toBeNull();
    expect(configs[0]?.env).not.toHaveProperty("PLATFORM_SECRET");
    expect(configs[0]?.mainModule).toBe("main.js");
  });
});
