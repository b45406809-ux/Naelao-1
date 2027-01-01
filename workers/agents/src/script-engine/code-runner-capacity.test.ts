import { describe, expect, it, vi } from "vitest";
import { buildCodeRunner } from "./code-runner.js";
import { verifyInternalRequest } from "@naelao/http";

describe("durable container capacity retry", () => {
  // D14-07: the container checks the token against the tenant in its scope; staging refuses the old v1 form.
  it("sends every container request with a v2 token", async () => {
    const seen: Array<{ path: string; v2: boolean; valid: boolean }> = [];
    const fetch = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      seen.push({ path, v2: /(^|,)v2=/.test(request.headers.get("x-naelao-internal-token") ?? ""),
        valid: await verifyInternalRequest(request, "tenant-a", "capacity-test-secret") });
      return Response.json(path === "/prewarm" ? { ok: true, result: { status: "warm" } } : { ok: true, result: { exit_code: 0 } });
    });
    const runner = buildCodeRunner({ platformSecret: "capacity-test-secret",
      toolSandbox: { idFromName: (name: string) => name, get: () => ({ fetch }) } as never, authorizeContainer: async () => true });
    await runner.run({ name: "code-exec.execute_bash", code: "echo", args: { commands: "echo" }, tier: 6, maxTier: 6,
      tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", userId: "owner-a", agentId: "agent-a", runId: "run-a" } as never);
    expect(seen).toEqual([{ path: "/prewarm", v2: true, valid: true }, { path: "/exec", v2: true, valid: true }]);
  });

  it("prewarms the project container before the first Bash escalation", async () => {
    const paths: string[] = [], names: string[] = [];
    const fetch = vi.fn(async (request: Request) => {
      paths.push(new URL(request.url).pathname);
      return Response.json(new URL(request.url).pathname === "/prewarm"
        ? { ok: true, result: { status: "warm", mutation_executed: false } }
        : { ok: true, result: { exit_code: 0, stdout: "done" } });
    });
    const runner = buildCodeRunner({
      platformSecret: "capacity-test-secret",
      toolSandbox: { idFromName: (name: string) => { names.push(name); return name; }, get: () => ({ fetch }) } as never,
      authorizeContainer: async () => true,
    });
    const result = await runner.run({ name: "code-exec.execute_bash", code: "echo done", args: { commands: "echo done" }, tier: 6, maxTier: 6,
      tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", userId: "owner-a", agentId: "agent-a", runId: "run-a" } as never);
    expect(result).toMatchObject({ ok: true });
    expect(names).toEqual(["sandbox:space-a:project-a"]);
    expect(paths).toEqual(["/prewarm", "/exec"]);
  });

  it("retries a persisted wait with the same authorized scope and request body", async () => {
    const requests: Array<{ scope: string | null; body: string }> = [];
    const fetch = vi.fn(async (request: Request) => {
      if (new URL(request.url).pathname === "/cancel") return Response.json({ cancelled: true });
      requests.push({ scope: request.headers.get("x-naelao-container-scope"), body: await request.clone().text() });
      if (requests.length === 1) return Response.json({ ok: false, status: "waiting_for_capacity", admission_id: "run-execution" },
        { status: 429, headers: { "retry-after": "0" } });
      return Response.json({ ok: true, result: "dispatched" });
    });
    const authorizeContainer = vi.fn(async () => true);
    const runner = buildCodeRunner({
      platformSecret: "capacity-test-secret",
      toolSandbox: { idFromName: (name: string) => name, get: () => ({ fetch }) } as never,
      authorizeContainer,
      containerTimeoutMs: 5_000,
    });
    const result = await runner.run({
      name: "container.execute", code: "printf safe", args: {}, tier: 6, maxTier: 6,
      tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", userId: "owner-a", agentId: "agent-a", runId: "run-a",
      executionId: "run-execution",
    } as never);
    expect(result).toMatchObject({ ok: true, output: "dispatched" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(authorizeContainer).toHaveBeenCalledTimes(2);
    expect(requests[1]).toEqual(requests[0]);
  });

  it("cancels a waiting admission if the live container grant was revoked", async () => {
    const paths: string[] = [];
    const fetch = vi.fn(async (request: Request) => {
      paths.push(new URL(request.url).pathname);
      return new URL(request.url).pathname === "/cancel"
        ? Response.json({ cancelled: true })
        : Response.json({ ok: false, status: "waiting_for_capacity", admission_id: "revoked-execution" },
          { status: 429, headers: { "retry-after": "0" } });
    });
    const authorizeContainer = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const runner = buildCodeRunner({
      platformSecret: "capacity-test-secret",
      toolSandbox: { idFromName: (name: string) => name, get: () => ({ fetch }) } as never,
      authorizeContainer,
      containerTimeoutMs: 5_000,
    });
    const result = await runner.run({ name: "container.execute", code: "printf safe", args: {}, tier: 6, maxTier: 6,
      tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", userId: "owner-a", agentId: "agent-a", runId: "run-a",
      executionId: "revoked-execution" } as never);
    expect(result).toMatchObject({ ok: false, error: "container_execution_denied" });
    expect(authorizeContainer).toHaveBeenCalledTimes(2);
    expect(paths).toEqual(["/exec", "/cancel"]);
  });

  it("binds the signed runtime scope to the monotonic authorization revision and cancels after revision drift", async () => {
    const paths: string[] = [];
    const scopes: Array<Record<string, unknown>> = [];
    const fetch = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path === "/cancel") return Response.json({ cancelled: true });
      scopes.push(JSON.parse(request.headers.get("x-naelao-container-scope") ?? "{}"));
      return Response.json({ ok: false, status: "waiting_for_capacity", admission_id: "revision-execution" },
        { status: 429, headers: { "retry-after": "0" } });
    });
    const authorizeContainer = vi.fn().mockResolvedValueOnce("space:2.project:4").mockResolvedValueOnce("space:3.project:4");
    const runner = buildCodeRunner({ platformSecret: "capacity-test-secret",
      toolSandbox: { idFromName: (name: string) => name, get: () => ({ fetch }) } as never,
      authorizeContainer, containerTimeoutMs: 5_000 });
    const result = await runner.run({ name: "container.execute", code: "printf safe", args: {}, tier: 6, maxTier: 6,
      tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", userId: "owner-a", agentId: "agent-a", runId: "run-a",
      executionId: "revision-execution" } as never);
    expect(result).toMatchObject({ ok: false, error: "container_execution_denied" });
    expect(scopes[0]?.authorizationRevision).toBe("space:2.project:4");
    expect(paths).toEqual(["/exec", "/cancel"]);
  });

  it("cancels the exact queued admission when bounded caller retries are exhausted", async () => {
    const paths: string[] = [];
    const fetch = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      paths.push(path);
      return path === "/cancel" ? Response.json({ cancelled: true })
        : Response.json({ ok: false, status: "waiting_for_capacity", admission_id: "exhausted-execution" },
          { status: 429, headers: { "retry-after": "0" } });
    });
    const runner = buildCodeRunner({ platformSecret: "capacity-test-secret",
      toolSandbox: { idFromName: (name: string) => name, get: () => ({ fetch }) } as never,
      authorizeContainer: async () => true, containerTimeoutMs: 10_000 });
    const result = await runner.run({ name: "container.execute", code: "printf safe", args: {}, tier: 6, maxTier: 6,
      tenantId: "tenant-a", spaceId: "space-a", projectId: "project-a", userId: "owner-a", agentId: "agent-a", runId: "run-a",
      executionId: "exhausted-execution" } as never);
    expect(result).toMatchObject({ ok: false, error: "container_capacity_wait_cancelled" });
    expect(paths).toEqual([...Array(6).fill("/exec"), "/cancel"]);
  });
});
