import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { mintInternalToken } from "@naelao/http";
import { COURSE_BUSINESS_EXTENSIONS } from "@naelao/agent-sdk";
import { registerGadgetMcpRoutes } from "./gadget-mcp.js";

/** Reading another add-on's table from a screen: only what its owner shares, only while it is there, never writing. */
function world() {
  const state = { store: "project-a" as string | null, shared: ["products"] as string[], reads: ["products"] };
  const calls: string[] = [];
  const manifest = (id: string) => {
    const value = JSON.parse(JSON.stringify(COURSE_BUSINESS_EXTENSIONS.find(item => item.manifest.id === id)!.manifest));
    for (const part of value.bundle.primitives) {
      if (part.shared) part.shared = state.shared;
      for (const grant of part.gadgetReads ?? []) if (grant.from) grant.tables = state.reads;
    }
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
      if (url.pathname === "/project-extension-runtime") return Response.json({ active: true, releaseValid: true, dependenciesResolved: true });
      if (url.pathname.startsWith("/projects/")) return Response.json({});
      if (url.pathname === "/extension-installations") return Response.json({ installations: [
        { instance_id: "install-courses", project_id: "project-a", status: "active", scope: "PROJECT_BOUND" },
        ...(state.store ? [{ instance_id: "install-store", project_id: state.store, status: "active", scope: "PROJECT_BOUND" }] : []),
      ] });
      const instanceId = url.searchParams.get("instance_id")!;
      return Response.json({ instance: { instance_id: instanceId, tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", instance_key: "default", status: "active", scope: "PROJECT_BOUND" },
        release: { signatureValid: true, dependenciesResolved: true }, manifest: manifest(instanceId === "install-store" ? "ext_store" : "ext_courses") });
    } }) },
    MICRO_APP_DO: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (request: Request) => {
      calls.push(`${name} ${request.headers.get("x-naelao-installation-id")}`);
      return Response.json({ result: { structuredContent: [] } });
    } }) },
  };
  const app = new Hono(); registerGadgetMcpRoutes(app as never);
  const path = "/spaces/space-a/projects/project-a/extensions/install-courses/canvases/courses/gadgets/store/records";
  const headers = async () => ({ "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-role": "admin",
    "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, "tenant-a") });
  const read = async (table = "products") => app.request(`${path}?operation=list&table=${table}`, { headers: await headers() }, env);
  const write = async () => app.request(path, { method: "POST", headers: await headers(), body: JSON.stringify({ operation: "delete", table: "products", id: "c1" }) }, env);
  return { state, calls, read, write, off };
}

describe("a screen reading another add-on's shared table", () => {
  it("reads from that add-on's own store", async () => {
    const w = world();
    expect((await w.read()).status).toBe(200);
    expect(w.calls).toEqual([expect.stringContaining("install-store")]);
    expect(w.calls[0]).toContain("project-a");
  });

  it("cannot write there, or read a table it was not granted", async () => {
    const w = world();
    expect((await w.write()).status).toBe(403);
    expect((await w.read("members")).status).toBe(403);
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
      expect((await w.read()).status).toBe(409);
    }
    expect(w.calls).toEqual([]);
  });
});
