import { mintInternalToken } from "@naelao/http";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { registerGadgetMcpRoutes } from "./gadget-mcp.js";

const secret = "screen-write-test-secret";
const INSTALL = `installation:${"a".repeat(36)}:ext_support_desk:space:${"b".repeat(36)}:project:${"c".repeat(36)}:bound`;
const url = `https://spaces.test/spaces/space-a/projects/project-a/extensions/${INSTALL}/canvases/board/gadgets/desk/records`;
const bundle = { id: "ext_desk", primitives: [
  { id: "desk", kind: "gadget" },
  { id: "board", kind: "canvas", gadgetWrites: [{ gadgetId: "desk", tables: ["tickets"], operations: ["insert"] }] },
] };

function setup(options: { enabled?: boolean; plan?: string } = {}) {
  const stored: Array<{ headers: Headers; body: { params: { name: string; arguments: unknown } } }> = [];
  const space = { fetch: vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/workflow-installation") return Response.json({
      instance: { instance_id: INSTALL, tenant_id: "tenant-a", space_id: "space-a", project_id: "project-a", scope: "PROJECT_BOUND", status: "active" },
      manifest: { id: "ext_desk", bundle }, release: { signatureValid: true, dependenciesResolved: true },
    });
    if (path === "/project-extension-runtime") return Response.json({ active: true, releaseValid: true, dependenciesResolved: true });
    if (path.startsWith("/projects/")) return Response.json({ id: "project-a" });
    return Response.json({ acquired: true });
  }) };
  const env = {
    PLATFORM_SECRET: secret,
    EXTENSION_SCREEN_WRITES_ENABLED: options.enabled === false ? "false" : "true",
    PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "x", plan_tier: options.plan ?? "free" }) }) }) },
    SPACE_DO: { idFromName: (name: string) => name, get: () => space },
    MICRO_APP_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      stored.push({ headers: request.headers, body: await request.json() });
      return Response.json({ jsonrpc: "2.0", result: { structuredContent: { inserted: true } } });
    } }) },
  } as never;
  const app = new Hono();
  registerGadgetMcpRoutes(app as never);
  const save = async (body: unknown, role = "member") => app.request(url, { method: "POST", body: JSON.stringify(body), headers: {
    "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"),
    "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "person-a", "x-naelao-role": role,
  } }, env);
  return { save, stored };
}
const insert = { operation: "insert", table: "tickets", record: { title: "Refund" } };

describe("saving from an extension screen", () => {
  it("saves a declared row into the extension's own table with the plan's size limit", async () => {
    const h = setup({ plan: "growth" });
    const response = await h.save(insert);
    expect(response.status).toBe(200);
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0]!.body.params).toEqual({ name: "app_desk_insert", arguments: { table: "tickets", record: { title: "Refund" } } });
    expect(h.stored[0]!.headers.get("x-naelao-storage-limit-bytes")).toBe(String(50 * 1024 * 1024));
  });

  it("refuses what the screen did not declare, viewers, and a switched-off host", async () => {
    const h = setup();
    expect((await h.save({ operation: "delete", table: "tickets", id: 1 })).status).toBe(403);
    expect((await h.save({ ...insert, table: "secrets" })).status).toBe(403);
    expect((await h.save(insert, "viewer")).status).toBe(403);
    expect((await h.save({ ...insert, id: 4 })).status).toBe(400);
    expect((await setup({ enabled: false }).save(insert)).status).toBe(404);
    expect(h.stored).toEqual([]);
  });
});
