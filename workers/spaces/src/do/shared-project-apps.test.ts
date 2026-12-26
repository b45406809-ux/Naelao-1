import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

describe("P24.09c a Project's business connections", () => {
  it("belong to one Project, are managed by its owner, and never show the account id", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member'),('s1','eve','admin')");
    const call = async (path: string, body?: unknown) => {
      const response = await space.fetch(new Request(`https://space${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined));
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const make = async (title: string) => (await call("/shared-projects", { space_id: "s1", title, idempotency_key: title, created_by: "alex" })).body;
    const first = await make("Acme"), second = await make("Birch");
    const at = (id: string, tail: string, who = "alex") => `/shared-projects/${id}/${tail}?space_id=s1&actor_id=${who}`;
    const invited = (await call(at(first.id, "invitations"), { principal_type: "human", principal_id: "sam" })).body;
    await call(at(first.id, `memberships/${invited.id}/accept`, "sam"), { revision: 1 });

    const account = { app: "gmail", connection_id: "ca_acme" };
    expect((await call(at(first.id, "app-save", "sam"), account)).status).toBe(403);
    expect((await call(at(first.id, "app-save", "eve"), account)).status).toBe(404);
    expect((await call(at(first.id, "app-save"), { app: "Bad App", connection_id: "x" })).status).toBe(400);
    expect((await call(at(first.id, "app-save"), account)).status).toBe(200);

    const listed = await call(at(first.id, "apps", "sam"));
    expect(listed.body).toMatchObject({ manage: false, data: [{ app: "gmail", connected_by: "alex" }] });
    expect(JSON.stringify(listed.body)).not.toContain("ca_acme");
    expect((await call(at(second.id, "apps"))).body.data).toEqual([]);
    expect((await call(at(first.id, "apps", "eve"))).status).toBe(404);

    expect((await call(at(first.id, "apps/gmail/remove", "sam"), {})).status).toBe(403);
    expect((await call(at(first.id, "apps/gmail/remove"), {})).status).toBe(200);
    expect((await call(at(first.id, "apps"))).body.data).toEqual([]);
  });
});
