import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// P24.04, P24.05: invitations, acceptance by the right person only, narrowing presets, removal and the lead.
function setup() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never);
  storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by,created_at) VALUES('bot1','s1','Bit','private','active','a1','bob','2026-01-01')");
  const call = async (actor: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await space.fetch(new Request(`https://space/shared-projects/${path}${path.includes("?") ? "" : `?space_id=s1&actor_id=${actor}`}`,
      { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const create = async () => (await (await space.fetch(new Request("https://space/shared-projects", { method: "POST",
    body: JSON.stringify({ space_id: "s1", title: "Launch", idempotency_key: "k", created_by: "alex" }) }))).json() as { id: string }).id;
  return { call, create };
}

describe("P24.04/05 shared Project membership", () => {
  it("invites once, lets only the invitee accept, and keeps the owner", async () => {
    const { call, create } = setup();
    const id = await create();
    const invited = await call("alex", `${id}/invitations`, { principal_type: "human", principal_id: "sam" });
    expect(invited.status).toBe(201);
    expect((await call("alex", `${id}/invitations`, { principal_type: "human", principal_id: "sam" })).status).toBe(409);
    expect((await call("sam", `${id}/members`)).body.data).toHaveLength(1);
    expect((await call("eve", `${id}/members`)).status).toBe(404);
    const accept = `${id}/memberships/${invited.body.id}/accept`;
    expect((await call("alex", accept, { revision: 1 })).status).toBe(403);
    expect((await call("sam", accept, { revision: 9 })).status).toBe(409);
    expect((await call("sam", accept, { revision: 1 })).body).toMatchObject({ status: "active", revision: 2 });
    expect((await call("sam", `${id}/members`)).body.data).toHaveLength(2);
    expect((await call("sam", `${id}/invitations`, { principal_type: "human", principal_id: "eve" })).status).toBe(403);
    const owner = (await call("alex", `${id}/members`)).body.data.find((row: { role: string }) => row.role === "owner");
    expect((await call("alex", `${id}/memberships/${owner.id}/remove`, { revision: 1 })).status).toBe(409);
  });

  it("gives a bot no more than asked, takes its lead away with it, and allows a fresh invitation", async () => {
    const { call, create } = setup();
    const id = await create();
    const invite = () => call("alex", `${id}/invitations`, { principal_type: "bot", principal_id: "bot1", preset: "shared_files" });
    const invited = await invite();
    expect((await call("alex", `${id}/lead`, { bot_id: "bot1" }, "PUT")).status).toBe(404);
    expect((await call("alex", `${id}/memberships/${invited.body.id}/accept`, { revision: 1 })).status).toBe(403);
    expect((await call("bob", `${id}/memberships/${invited.body.id}/accept`, { revision: 1, accepted_preset: "full" })).body.accepted_preset).toBe("shared_files");
    expect((await call("alex", `${id}/lead`, { bot_id: "bot1" }, "PUT")).status).toBe(200);
    expect((await call("bob", `${id}/memberships/${invited.body.id}/remove`, { revision: 3 })).body.status).toBe("revoked");
    expect((await call("alex", `${id}/members`)).body.data).toHaveLength(1);
    expect((await invite()).status).toBe(201);
    expect((await call("alex", `${id}/invitations`, { principal_type: "bot", principal_id: "nope" })).status).toBe(404);
  });
});
