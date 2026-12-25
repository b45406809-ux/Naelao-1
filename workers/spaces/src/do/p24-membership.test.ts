import { describe, expect, it } from "vitest";
import { applyMigrations, queryOne, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";
import { presetAllows, suspendBotGrants } from "./shared-project-members.js";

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
  return { call, create, storage };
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

  it("authorizes a run only while the person, the bot's grant and its owner all still stand", async () => {
    const { call, create, storage } = setup();
    const id = await create();
    const thread = storage.sql.exec("SELECT id FROM threads WHERE project_id = ?", id).toArray()[0]!.id as string;
    const invited = await call("alex", `${id}/invitations`, { principal_type: "bot", principal_id: "bot1", preset: "edit_named_target", target: "plan.md" });
    const ask = (actor: string, extra: Record<string, unknown> = {}) => call(actor, `${id}/run-authority`, { bot_id: "bot1", thread_id: thread, ...extra });
    expect((await ask("alex")).status).toBe(404);
    await call("bob", `${id}/memberships/${invited.body.id}/accept`, { revision: 1 });
    expect((await ask("alex")).body).toMatchObject({ project_id: id, preset: "edit_named_target", target: "plan.md",
      performer: { acting_bot_id: "bot1", bot_owner_id: "bob" }, membership: { id: invited.body.id, revision: 2 } });
    expect((await ask("eve")).status).toBe(404);
    expect((await ask("alex", { thread_id: "other" })).status).toBe(404);
    expect((await call("alex", `shp_forged/run-authority`, { bot_id: "bot1", thread_id: thread })).status).toBe(404);
    storage.sql.exec("UPDATE projects SET created_by = 'carol' WHERE id = 'bot1'");
    expect((await ask("alex")).body.error_code).toBe("reacceptance_required");
    storage.sql.exec("UPDATE projects SET created_by = 'bob' WHERE id = 'bot1'");
    await call("alex", `${id}/memberships/${invited.body.id}/remove`, { revision: 2 });
    expect((await ask("alex")).status).toBe(404);
  });

  it("allows nothing beyond the accepted preset", () => {
    expect(presetAllows("edit_named_target", "plan.md", { kind: "write_file", path: "plan.md" })).toBe(true);
    expect(presetAllows("edit_named_target", "plan.md", { kind: "write_file", path: "other.md" })).toBe(false);
    expect(presetAllows("shared_files", null, { kind: "write_file", path: "plan.md" })).toBe(false);
    expect(presetAllows("read_only", null, { kind: "other_effect" })).toBe(false);
    expect(presetAllows("read_only", null, { kind: "read" })).toBe(true);
  });

  it("narrows a grant at once, waits for the bot's owner to widen it, and suspends it for a new owner", async () => {
    const { call, create, storage } = setup();
    const id = await create();
    const invited = await call("alex", `${id}/invitations`, { principal_type: "bot", principal_id: "bot1", preset: "shared_files" });
    const base = `${id}/memberships/${invited.body.id}`;
    await call("bob", `${base}/accept`, { revision: 1 });
    expect((await call("alex", `${base}/preset`, { revision: 2, preset: "full" })).body).toMatchObject({ revision: 3, needs_acceptance: true });
    const row = () => queryOne<{ accepted_preset: string | null; status: string }>(storage.sql as never, "SELECT accepted_preset, status FROM shared_project_memberships WHERE id = ?", invited.body.id)!;
    expect(row().accepted_preset).toBe("shared_files");
    expect((await call("alex", `${base}/accept`, { revision: 3 })).status).toBe(403);
    expect((await call("bob", `${base}/accept`, { revision: 3 })).body.accepted_preset).toBe("full");
    expect((await call("alex", `${base}/preset`, { revision: 4, preset: "read_only" })).body.needs_acceptance).toBe(false);
    expect(row().accepted_preset).toBe("read_only");
    expect((await call("alex", `${base}/preset`, { revision: 1, preset: "full" })).status).toBe(409);
    suspendBotGrants(storage.sql as never, "bot1", "2026-12-23T00:00:00.000Z");
    expect(row()).toEqual({ accepted_preset: null, status: "pending" });
  });

  it("hands ownership over only when the successor accepts", async () => {
    const { call, create } = setup();
    const id = await create();
    const invited = await call("alex", `${id}/invitations`, { principal_type: "human", principal_id: "sam" });
    const base = `${id}/memberships/${invited.body.id}`;
    await call("sam", `${base}/accept`, { revision: 1 });
    expect((await call("sam", `${base}/accept-ownership`, { revision: 2 })).body.error_code).toBe("no_ownership_offer");
    expect((await call("sam", `${base}/offer-ownership`, { revision: 2 })).status).toBe(403);
    expect((await call("alex", `${base}/offer-ownership`, { revision: 2 })).status).toBe(200);
    expect((await call("alex", `${base}/accept-ownership`, { revision: 3 })).status).toBe(403);
    expect((await call("sam", `${base}/accept-ownership`, { revision: 3 })).body.role).toBe("owner");
    const roles = (await call("sam", `${id}/members`)).body.data.map((m: { principal_id: string; role: string }) => [m.principal_id, m.role]).sort();
    expect(roles).toEqual([["alex", "admin"], ["sam", "owner"]]);
  });

  it("lets only the owner archive and restore, and grants nothing while archived", async () => {
    const { call, create } = setup();
    const id = await create();
    const invited = await call("alex", `${id}/invitations`, { principal_type: "human", principal_id: "sam" });
    await call("sam", `${id}/memberships/${invited.body.id}/accept`, { revision: 1 });
    const bot = await call("alex", `${id}/invitations`, { principal_type: "bot", principal_id: "bot1" });
    expect((await call("sam", `${id}/archive`, {})).status).toBe(403);
    expect((await call("alex", `${id}/archive`, {})).body.status).toBe("archived");
    expect((await call("bob", `${id}/memberships/${bot.body.id}/accept`, { revision: 1 })).body.error_code).toBe("project_archived");
    expect((await call("alex", `${id}/restore`, {})).body.status).toBe("active");
    expect((await call("bob", `${id}/memberships/${bot.body.id}/accept`, { revision: 1 })).status).toBe(200);
  });

  it("lists which bots joined each shared Project, only once they accept", async () => {
    const { call, create, storage } = setup();
    const id = await create();
    const list = async () => (await (await new SpaceDO({ storage } as never, { PLATFORM_SECRET: "p24" } as never)
      .fetch(new Request("https://space/shared-projects?space_id=s1&viewer_id=alex"))).json() as { data: Array<{ bot_ids: string[] }> }).data[0]!.bot_ids;
    const invited = await call("alex", `${id}/invitations`, { principal_type: "bot", principal_id: "bot1", preset: "read_only" });
    expect(await list()).toEqual([]);
    expect((await call("bob", `${id}/memberships/${invited.body.id}/accept`, { revision: 1 })).status).toBe(200);
    expect(await list()).toEqual(["bot1"]);
  });
});

describe("P24.12 optional shared funding", () => {
  it("is off until the lead bot's owner switches it on, and covers only other people's bots", async () => {
    const { call, create, storage } = setup();
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by,created_at,entity_type) VALUES('host','s1','Lead','private','active','a2','alex','2026-01-01','bot')");
    storage.sql.exec("UPDATE projects SET entity_type='bot' WHERE id='bot1'");
    const id = await create();
    const thread = queryOne<{ id: string }>(storage.sql as never, "SELECT id FROM threads WHERE project_id=?", id)!.id;
    for (const [bot, owner] of [["host", "alex"], ["bot1", "bob"]] as const) {
      const invited = await call("alex", `${id}/invitations`, { principal_type: "bot", principal_id: bot, preset: "read_only" });
      await call(owner, `${id}/memberships/${invited.body.id}/accept`, { revision: 1 });
    }
    const set = (actor: string) => call(actor, `${id}/funding`, { enabled: true }, "PUT");
    const run = (bot: string) => call("alex", `${id}/run-authority`, { bot_id: bot, thread_id: thread });
    await call("alex", `${id}/lead`, { bot_id: "host" }, "PUT");
    expect((await set("alex")).body.error_code).toBe("bot_daily_limit_required");
    storage.sql.exec("UPDATE projects SET daily_spend_cap_credits=100 WHERE id='host'");
    expect((await run("bot1")).body.funding_bot_id).toBeUndefined();
    expect((await set("bob")).status).toBe(404);
    expect((await set("alex")).body).toEqual({ funding_bot_id: "host" });
    expect((await run("bot1")).body.funding_bot_id).toBe("host");
    expect((await run("host")).body.funding_bot_id).toBeUndefined();
    storage.sql.exec("UPDATE projects SET created_by='carol' WHERE id='host'"); // the lead bot changed hands
    expect((await run("bot1")).body.funding_bot_id).toBeUndefined();
  });
});

describe("P24.09e shared Project files", () => {
  it("open to a current member only, never to an invitation", async () => {
    const { call, create } = setup();
    const id = await create();
    const look = async (actor: string) => (await call(actor, `${id}/files-access`)).status;
    expect(await look("alex")).toBe(200);
    expect((await call("alex", `${id}/files-access`)).body.thread_ids).toHaveLength(1);
    const invited = await call("alex", `${id}/invitations`, { principal_type: "human", principal_id: "sam" });
    expect(await look("sam")).toBe(404);
    await call("sam", `${id}/memberships/${invited.body.id}/accept`, { revision: 1 });
    expect(await look("sam")).toBe(200);
    expect(await look("eve")).toBe(404);
  });
});
