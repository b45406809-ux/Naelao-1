import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import { registerExtensionGadgetRoutes } from "./extension-gadget.js";

describe("extension workflow Gadget bridge", () => {
  it("blocks Gadget access when its tenant or Space is inactive", async () => {
    const spaceFetch = vi.fn();
    const actorFetch = vi.fn();
    const env = { PLATFORM_SECRET: "test-secret", PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
      SPACE_DO: { idFromName: vi.fn(), get: () => ({ fetch: spaceFetch }) },
      MICRO_APP_DO: { idFromName: vi.fn(), get: () => ({ fetch: actorFetch }) } };
    const app = new Hono(); registerExtensionGadgetRoutes(app as never);
    const token = await mintInternalToken(env.PLATFORM_SECRET, "tenant-a");
    const response = await app.request("/spaces/space-a/internal/extensions/install-a/gadgets/journal/insert", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ project_id: "project-a", workflow_id: "record_order", arguments: { table: "orders", record: { id: "one" } } }),
    }, env as never);
    expect(response.status).toBe(404);
    expect(spaceFetch).not.toHaveBeenCalled();
    expect(actorFetch).not.toHaveBeenCalled();
  });

  it("forwards only a declared Gadget operation to the exact named project install", async () => {
    let rpc: Record<string, unknown> | null = null;
    let auditActor: string | null = null;
    const resourceClaims: Record<string, unknown>[] = [], resourceReleases: Record<string, unknown>[] = [];
    const spaceStub = { fetch: vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/extension-runtime-work") return Response.json({ acquired: true, released: true });
      if (path === "/extension-resource-operation") { resourceClaims.push(await request.json() as Record<string, unknown>); return Response.json({ lease_id: "12345678-1234-1234-1234-123456789abc" }); }
      if (path === "/extension-resource-operation/release") { resourceReleases.push(await request.json() as Record<string, unknown>); return Response.json({ released: true, status: "released" }); }
      return new Response(JSON.stringify({
      instance: { instance_id: "install-a", tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_key: "mentor2", status: "active", scope: "PROJECT_BOUND" },
      release: { signatureValid: true, dependenciesResolved: true, publisher: { keyId: "publisher-key" } },
      manifest: { id: "ext_mentor", bundle: { id: "ext_mentor", version: "1.0.0", primitives: [
        { id: "journal", kind: "gadget" }, { id: "record_order", kind: "workflow", entry: "./record-order.ts", toolNames: ["extension.gadget.insert", "extension.gadget.update"] },
      ], workerRoles: [{ principal: "project_member", execution: "worker", invocation: "workflow_step", entry: "./record-order.ts", primitiveIds: ["record_order"], gadgetActions: [{ gadgetId: "journal", operations: ["extension.gadget.insert", "extension.gadget.update"], tables: ["orders"] }] }] } },
      }), { headers: { "content-type": "application/json" } });
    }) };
    const env = {
      PLATFORM_SECRET: "test-secret",
      PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "space-a" }) }) }) },
      SPACE_DO: { idFromName: () => "space-do", get: () => spaceStub },
      MICRO_APP_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
        auditActor = request.headers.get("x-naelao-user-id");
        rpc = await request.json() as Record<string, unknown>;
        return Response.json({ jsonrpc: "2.0", id: "1", result: { structuredContent: { inserted: true } } });
      } }) },
    };
    const app = new Hono(); registerExtensionGadgetRoutes(app as never);
    const token = await mintInternalToken(env.PLATFORM_SECRET, "tenant-a");
    const response = await app.request("/spaces/space-a/internal/extensions/install-a/gadgets/journal/insert", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ project_id: "project-a", workflow_id: "record_order", arguments: { table: "orders", record: { id: "one" } } }),
    }, env as never);
    expect(response.status).toBe(200);
    await response.json();
    expect(auditActor).toBe("workflow:record_order");
    expect(rpc).toMatchObject({ method: "tools/call", params: { name: "app_mentor2_journal_insert", arguments: { table: "orders", record: { id: "one" } } } });
    const updated = await app.request("/spaces/space-a/internal/extensions/install-a/gadgets/journal/update", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ project_id: "project-a", workflow_id: "record_order", arguments: { table: "orders", id: "one", record: { status: "closed" } } }),
    }, env as never);
    expect(updated.status).toBe(200);
    await updated.json();
    expect(rpc).toMatchObject({ method: "tools/call", params: { name: "app_mentor2_journal_update", arguments: { table: "orders", id: "one", record: { status: "closed" } } } });
    const deniedTable = await app.request("/spaces/space-a/internal/extensions/install-a/gadgets/journal/insert", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ project_id: "project-a", workflow_id: "record_order", arguments: { table: "private_notes", record: { id: "secret" } } }),
    }, env as never);
    expect(deniedTable.status).toBe(403);
    const resourceBacked = await app.request("/spaces/space-a/internal/extensions/install-a/gadgets/journal/insert", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
      body: JSON.stringify({ project_id: "project-a", workflow_id: "record_order", arguments: { table: "orders", record: { id: "resource-backed" } },
        resource_mode: "structured_data", resource_grant: { requirement_id: "orders", operation_id: "insert", gadget_id: "journal",
          manifest_sha256: "a".repeat(64), resource_sha256: "b".repeat(64), installation_generation: 2, grant_revision: 4 } }),
    }, env as never);
    expect(resourceBacked.status).toBe(200);
    await resourceBacked.json();
    expect(resourceClaims).toMatchObject([{ requirementId: "orders", operationId: "insert", gadgetId: "journal", table: "orders",
      manifestSha256: "a".repeat(64), resourceSha256: "b".repeat(64), installationGeneration: 2, grantRevision: 4 }]);
    await vi.waitFor(() => expect(resourceReleases).toMatchObject([{ instanceId: "install-a", leaseId: "12345678-1234-1234-1234-123456789abc" }]));
    expect(spaceStub.fetch).toHaveBeenCalledTimes(12);
  });

  it("rejects wrong-project and undeclared Gadget requests without touching the actor", async () => {
    const spaceStub = { fetch: vi.fn(async () => Response.json({
      instance: { instance_id: "install-a", tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_key: "default", status: "active", scope: "PROJECT_BOUND" },
      manifest: { id: "ext_mentor", bundle: { id: "ext_mentor", version: "1.0.0", primitives: [{ id: "journal", kind: "gadget" }] } },
    })) };
    const actorFetch = vi.fn(async () => Response.json({}));
    const env = { PLATFORM_SECRET: "test-secret", PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "space-a" }) }) }) },
      SPACE_DO: { idFromName: () => "space-do", get: () => spaceStub }, MICRO_APP_DO: { idFromName: (name: string) => name, get: () => ({ fetch: actorFetch }) } };
    const app = new Hono(); registerExtensionGadgetRoutes(app as never);
    const token = await mintInternalToken(env.PLATFORM_SECRET, "tenant-a"), headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const wrongProject = await app.request("/spaces/space-a/internal/extensions/install-a/gadgets/journal/list", { method: "POST", headers, body: JSON.stringify({ project_id: "project-b", arguments: { table: "orders" } }) }, env as never);
    expect(wrongProject.status).toBe(403);
    const wrongGadget = await app.request("/spaces/space-a/internal/extensions/install-a/gadgets/private_data/list", { method: "POST", headers, body: JSON.stringify({ project_id: "project-a", arguments: { table: "orders" } }) }, env as never);
    expect(wrongGadget.status).toBe(403);
    expect(actorFetch).not.toHaveBeenCalled();
  });

  it("saves a channel's row only into its declared fields, marked as outside content", async () => {
    let rpc: Record<string, unknown> | null = null, outside: string | null = null;
    const spaceStub = { fetch: vi.fn(async (request: Request) => new URL(request.url).pathname === "/extension-runtime-work"
      ? Response.json({ acquired: true, released: true }) : Response.json({
        instance: { instance_id: "install-a", tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_key: "default", status: "active", scope: "PROJECT_BOUND" },
        release: { signatureValid: true, dependenciesResolved: true },
        manifest: { id: "ext_desk", capabilityRequirements: ["channel.invoke", "extension.channel.save"], bundle: { id: "ext_desk", primitives: [
          { id: "desk", kind: "gadget" }, { id: "chat", kind: "channel", provider: "telegram", saves: { gadgetId: "desk", table: "tickets", fields: ["title", "contact"] } }] } },
      })) };
    const env = { PLATFORM_SECRET: "test-secret", EXTENSION_CHANNEL_SAVES_ENABLED: "true",
      PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ plan_tier: "free" }) }) }) },
      SPACE_DO: { idFromName: () => "space-do", get: () => spaceStub },
      MICRO_APP_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
        outside = request.headers.get("x-naelao-outside-content");
        rpc = await request.json() as Record<string, unknown>;
        return Response.json({ jsonrpc: "2.0", id: "1", result: { structuredContent: { inserted: true } } });
      } }) } };
    const app = new Hono(); registerExtensionGadgetRoutes(app as never);
    const headers = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, "tenant-a") };
    const save = (record: unknown, extra: object = {}, bindings: object = env) => app.request("/spaces/space-a/internal/extensions/install-a/channel-records",
      { method: "POST", headers, body: JSON.stringify({ project_id: "project-a", provider: "telegram", record, ...extra }) }, bindings as never);
    expect((await save({ title: "x" }, {}, { ...env, EXTENSION_CHANNEL_SAVES_ENABLED: "false" })).status).toBe(404);
    for (const record of [{ title: "x", role: "owner" }, { outside_content: "x" }, { title: { nested: true } }, { title: "x".repeat(2001) }, {}])
      expect((await save(record)).status).toBe(400);
    expect((await save({ title: "x" }, { provider: "slack" })).status).toBe(403);
    expect((await save({ title: "x" }, { project_id: "project-b" })).status).toBe(403);
    expect(rpc).toBeNull();
    const saved = await save({ title: "Printer broken", contact: "sam" });
    expect(saved.status).toBe(200);
    await saved.json();
    expect(outside).toBe("telegram");
    expect(rpc).toMatchObject({ params: { name: "app_desk_insert", arguments: { table: "tickets", record: { title: "Printer broken", contact: "sam" } } } });
  });
});
