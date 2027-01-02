import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import { COURSE_BUSINESS_EXTENSIONS } from "@naelao/agent-sdk";
import { registerGadgetMcpRoutes } from "./gadget-mcp.js";

/** Reading another add-on's table from a screen: only what its owner shares, only while it is there, never writing. */
function world() {
  const state = { store: "project-a" as string | null, shared: ["products"] as string[], reads: ["products"], events: true,
    readerType: "naelao.product@1", approved: true, revokeDuringSource: false, generation: 1,
    providerInstallationId: "install-store", providerGeneration: 1, approvedProviderGeneration: 1, additionalStore: false };
  const sharedRequirement = { id: "store_records", kind: "shared_records", apiVersion: "1.0", scope: "project",
    binding: { from: "ext_store", gadgetId: "store", typeId: "naelao.product@1", table: "products", fields: ["id", "name"], actionIds: ["receivestock"] },
    operations: [{ id: "read" }, { id: "events" }, { id: "ask_to_change.receivestock" }], limits: { requestsPerMinute: 60, maxConcurrent: 4, maxBytesPerOperation: 32768 } };
  const calls: string[] = [];
  const rpcCalls: Array<{ name?: string; arguments?: Record<string, unknown> }> = [];
  const manifest = (id: string) => {
    const value = JSON.parse(JSON.stringify(COURSE_BUSINESS_EXTENSIONS.find(item => item.manifest.id === id)!.manifest));
    for (const part of value.bundle.primitives) {
      if (part.shared) part.shared = state.shared;
      if (part.kind === "gadget" && id === "ext_store") { part.recordTypes = [{ typeId: "naelao.product@1", table: "products", fields: ["id", "name"] }];
        part.businessActions = [{ id: "receivestock" }]; }
      for (const grant of part.gadgetReads ?? []) if (grant.from) { grant.tables = state.reads; grant.events = state.events;
        grant.recordTypes = [{ typeId: state.readerType, table: "products", fields: ["id", "name"] }]; grant.askToChange = ["receivestock"]; }
    }
    if (id === "ext_courses") value.resourceRequirements = [JSON.parse(JSON.stringify(sharedRequirement))];
    return value;
  };
  const off = new Set<string>();
  const env: any = {
    SCRIPTS_R2: { get: async (key: string) => off.has(key) ? {} : null },
    PLATFORM_SECRET: "test-secret", EXTENSION_SCREEN_WRITES_ENABLED: "true",
    PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ 1: 1 }) }) }) },
    SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === "/extension-runtime-work") return Response.json({ acquired: true, released: true });
      if (url.pathname === "/extension-resource-operation") return Response.json({ lease_id: "00000000-0000-4000-8000-000000000001" });
      if (url.pathname === "/extension-resource-operation/release") return Response.json({ released: true });
      if (url.pathname === "/project-extension-runtime") return Response.json({ active: true, releaseValid: true, dependenciesResolved: true });
      if (url.pathname === "/extension-resource-grants") {
        const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(sharedRequirement))))]
          .map(byte => byte.toString(16).padStart(2, "0")).join("");
        return Response.json({ installation: { status: "active", generation: state.generation, manifest_sha256: "manifest-courses" },
          requirements: [{ requirement_id: "store_records", kind: "shared_records", shared_record: { from: "ext_store", gadget_id: "store",
            type_id: "naelao.product@1", table: "products", fields: ["id", "name"] } }],
          grants: state.approved ? [{ requirement_id: "store_records", status: "approved", revision: 1, installation_generation: 1,
            manifest_sha256: "manifest-courses", resource_sha256: digest, operations: ["read", "events", "ask_to_change.receivestock"], tables: ["products"],
            shared_provider_instance_id: state.providerInstallationId, shared_provider_generation: state.approvedProviderGeneration }] : [] });
      }
      if (url.pathname.startsWith("/projects/")) return Response.json({});
      if (url.pathname === "/extension-installations") return Response.json({ installations: [
        { instance_id: "install-courses", project_id: "project-a", status: "active", scope: "PROJECT_BOUND" },
        ...(state.store ? [{ instance_id: "install-store", project_id: state.store, status: "active", scope: "PROJECT_BOUND" }] : []),
        ...(state.additionalStore ? [{ instance_id: "install-store-2", project_id: state.store, status: "active", scope: "PROJECT_BOUND" }] : []),
      ] });
      const instanceId = url.searchParams.get("instance_id")!;
      const isStore = instanceId.startsWith("install-store");
      return Response.json({ instance: { instance_id: instanceId, tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_key: "default", status: "active", scope: "PROJECT_BOUND", generation: isStore ? state.providerGeneration : state.generation },
        release: { signatureValid: true, dependenciesResolved: true }, manifest: manifest(isStore ? "ext_store" : "ext_courses") });
    } }) },
    MICRO_APP_DO: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (request: Request) => {
      calls.push(`${name} ${request.headers.get("x-naelao-installation-id")} ${new URL(request.url).pathname}`);
      if (new URL(request.url).pathname === "/mcp") {
        const rpc = await request.clone().json() as { params?: { name?: string; arguments?: Record<string, unknown> } };
        rpcCalls.push({ name: rpc.params?.name, arguments: rpc.params?.arguments });
        if (state.revokeDuringSource) state.approved = false;
        if (rpc.params?.name?.endsWith("_events")) return Response.json({ events: [{ sequence: 1, eventId: "event-1", typeId: "naelao.product@1", table: "products", recordId: "p-1", operation: "created", createdAt: 1 }], nextCursor: 1 });
      }
      return Response.json({ result: { structuredContent: [] } });
    } }) },
  };
  const app = new Hono(); registerGadgetMcpRoutes(app as never);
  const path = "/spaces/space-a/projects/project-a/extensions/install-courses/canvases/courses/gadgets/store/records";
  const headers = async () => ({ "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-role": "admin",
    "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, "tenant-a") });
  const read = async (table = "products") => app.request(`${path}?operation=list&table=${table}`, { headers: await headers() }, env);
  const readEvents = async (tenantId = "tenant-a") => app.request(`${path}?operation=events&table=products&after=0&limit=50`, { headers: {
    "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-role": "admin",
    "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
  } }, env);
  const askToChange = async () => app.request(`/spaces/space-a/projects/project-a/extensions/install-courses/canvases/courses/gadgets/store/actions/receivestock?table=products`,
    { method: "POST", headers: await headers(), body: JSON.stringify({ productId: "p-1", quantity: 2, expectedVersion: 1, reason: "delivery", idempotencyKey: "local-test-key-0001" }) }, env);
  const write = async () => app.request(path, { method: "POST", headers: await headers(), body: JSON.stringify({ operation: "delete", table: "products", id: "c1" }) }, env);
  return { state, calls, rpcCalls, read, readEvents, write, askToChange, off };
}

describe("a screen reading another add-on's shared table", () => {
  it("reads from that add-on's own store", async () => {
    const w = world();
    expect((await w.read()).status).toBe(200);
    expect(w.calls).toEqual([expect.stringContaining("install-store")]);
    expect(w.calls[0]).toContain("project-a");
  });

  it("denies shared reads and polls without the current host-owned install receipt", async () => {
    const w = world(); w.state.approved = false;
    expect((await w.read()).status).toBe(403);
    expect((await w.readEvents()).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("fences a provider response when the reader grant is revoked during the call", async () => {
    const w = world(); w.state.revokeDuringSource = true;
    const response = await w.readEvents();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "extension_shared_record_install_revoked" });
    expect(w.calls).toHaveLength(1);
  });

  it("does not carry an approval into a new consumer installation generation", async () => {
    const w = world(); w.state.generation = 2;
    expect((await w.read()).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("does not carry an approval to another provider installation or provider generation", async () => {
    const w = world(); w.state.providerInstallationId = "another-store-install";
    expect((await w.read()).status).toBe(403);
    expect(w.calls).toEqual([]);
    const reinstalled = world(); reinstalled.state.providerGeneration = 2;
    expect((await reinstalled.readEvents()).status).toBe(403);
    expect(reinstalled.calls).toEqual([]);
  });

  it("uses the exact provider installation selected by the owner when two are active", async () => {
    const w = world(); w.state.additionalStore = true; w.state.providerInstallationId = "install-store-2";
    expect((await w.read()).status).toBe(200);
    expect(w.calls).toEqual([expect.stringContaining("install-store-2")]);
  });

  it("reads the provider's ordered shared-record events through the same Project grant", async () => {
    const w = world(), response = await w.readEvents();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ events: [{ sequence: 1, eventId: "event-1", typeId: "naelao.product@1", recordId: "p-1" }], nextCursor: 1 });
    expect(w.calls).toEqual([expect.stringContaining("install-store")]);
    expect(w.rpcCalls).toEqual([{ name: "app_store_events", arguments: { table: "products", typeId: "naelao.product@1", after: 0, limit: 50 } }]);
  });

  it("runs only an owner-approved shared provider action and holds the grant lease", async () => {
    const w = world();
    const response = await w.askToChange();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(w.calls).toEqual([expect.stringContaining("/business-actions/receivestock")]);
  });

  it("denies a shared provider action before any provider call when its owner grant is absent", async () => {
    const w = world(); w.state.approved = false;
    expect((await w.askToChange()).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("cannot write there, or read a table it was not granted", async () => {
    const w = world();
    expect((await w.write()).status).toBe(403);
    expect((await w.read("members")).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("denies events when the signed reader grant does not include them", async () => {
    const w = world(); w.state.events = false;
    expect((await w.readEvents()).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("denies event access when the reader's versioned type does not match the source", async () => {
    const w = world(); w.state.readerType = "naelao.order@1";
    expect((await w.readEvents()).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("denies a foreign tenant before contacting the source installation", async () => {
    const w = world();
    expect((await w.readEvents("tenant-b")).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("gets nothing its source does not share, even when it asks for it", async () => {
    const w = world();
    w.state.reads = ["members"];
    expect((await w.read("members")).status).toBe(409);
    w.state.reads = ["products"]; w.state.shared = [];
    expect((await w.read()).status).toBe(409);
    expect(w.calls).toEqual([]);
  });

  it("stops while the owner has sharing switched off", async () => {
    const w = world(), key = "public-sites-data/tenant-a/space-a/install-courses/sharing-off/ext_store";
    w.off.add(key);
    const refused = await w.read();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error_code: "extension_sharing_disabled" });
    expect(w.calls).toEqual([]);
    w.off.delete(key);
    expect((await w.read()).status).toBe(200);
  });

  it("stops when the source is removed, and never reaches into another project", async () => {
    const w = world();
    for (const store of [null, "project-b"]) {
      w.state.store = store;
      const read = await w.read(), events = await w.readEvents();
      expect(read.status).toBe(409);
      expect(await read.json()).toMatchObject({ error_code: "extension_shared_source_disconnected" });
      expect(events.status).toBe(409);
    }
    expect(w.calls).toEqual([]);
  });
});
