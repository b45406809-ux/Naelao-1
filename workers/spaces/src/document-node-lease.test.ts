import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { SpaceDO } from "./do/SpaceDO.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

describe("editing a Project document", () => {
  it("takes the lease with the verified tenant; the Space database has no tenant column", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, name TEXT); INSERT INTO projects VALUES('p','s','Notes')");
    const sql = { exec: (query: string, ...values: unknown[]) => { const rows = db.prepare(query).all(...values as never[]); return { toArray: () => rows }; } };
    const agents = vi.fn(async (_request: Request) => Response.json({ granted: true }));
    const lease = (SpaceDO.prototype as unknown as { handleDocumentNodeLease(p: string, n: string, url: URL, request: Request): Promise<Response> }).handleDocumentNodeLease;
    const response = await lease.call({ ctx: { storage: { sql } }, env: { PLATFORM_SECRET: "secret", AGENTS_WORKER: { fetch: agents } } } as never,
      "p", "clause-1", new URL("http://space-do/lease?space_id=s&viewer_id=u&tenant_id=t"), new Request("http://space-do/lease", { method: "POST", body: JSON.stringify({ operation: "claim" }) }));
    expect(response.status).toBe(200);
    expect(await agents.mock.calls[0]![0].json()).toMatchObject({ tenant_id: "t", space_id: "s", project_id: "p", holder_id: "u" });
  });
});
