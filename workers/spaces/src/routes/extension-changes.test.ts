import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { registerExtensionChangeRoutes } from "./extension-changes.js";

const INSTALL = `installation:${"a".repeat(36)}:ext_chaser:space:${"b".repeat(36)}:project:${"c".repeat(36)}:bound`;

function world() {
  const storage = createDOStorage();
  storage.sql.exec(readFileSync(new URL("../../../../infra/migrations/0391_extension_app_changes.sql", import.meta.url), "utf8"));
  const env = { PLATFORM_SECRET: "test-secret", EXTENSION_APPS_ENABLED: "true",
    PLATFORM_DB: { prepare: (query: string) => ({ bind: (...values: unknown[]) => {
      const run = () => storage.sql.exec(query, ...values);
      return { run: async () => ({ meta: { changes: run().changes ?? 0 } }), all: async () => ({ results: run().toArray() }) };
    } }) },
    SPACE_DO: { idFromName: () => "id", get: () => ({ fetch: async () => Response.json({
      instance: { tenant_id: "t", space_id: "s", project_id: "p", status: "active" },
      manifest: { bundle: { apps: [{ id: "mail", app: "gmail", purpose: "Chase invoices", actions: [], changes: ["GMAIL_SEND_EMAIL"] }] } } }) }) } };
  const app = new Hono(); registerExtensionChangeRoutes(app as never, async () => null);
  const call = async (method: string, body?: unknown, project = "p") => app.request(`/spaces/s/projects/${project}/extensions/${INSTALL}/changes`, {
    method, ...(body ? { body: JSON.stringify(body) } : {}),
    headers: { "x-naelao-tenant-id": "t", "x-naelao-user-id": "owner", "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, "t") } }, env as never);
  return { call };
}

describe("what an extension may send or change", () => {
  it("lists declared actions and keeps the owner's daily allowance", async () => {
    const w = world(), allow = (per_day: unknown, action = "GMAIL_SEND_EMAIL") => w.call("PUT", { entry_id: "mail", action, per_day });
    const perDay = async () => (await (await w.call("GET")).json() as { actions: Array<{ per_day: number }> }).actions.map(item => item.per_day);
    expect(await perDay()).toEqual([0]);
    expect((await allow(5)).status).toBe(200);
    expect((await allow(7)).status).toBe(200);
    expect(await perDay()).toEqual([7]);
    for (const bad of [-1, 101, 1.5, "5"]) expect((await allow(bad)).status).toBe(400);
    expect((await allow(1, "GMAIL_DELETE_MESSAGE")).status).toBe(400);
    expect((await allow(0)).status).toBe(200);
    expect(await perDay()).toEqual([0]);
    expect((await w.call("GET", undefined, "other")).status).toBe(404);
  });
});
