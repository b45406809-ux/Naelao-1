import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import spacesWorker from "./index.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

const secret = "leave-route-secret";

async function harness(members: Array<[string, string]>, ownedBots: Array<{ id: string; name: string }> = []) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  for (const [id, role] of members) {
    db.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)").run(`m-${id}`, "s1", "t1", id, role);
  }
  const doCalls: Array<{ method: string; path: string }> = [];
  const spaceStub = {
    fetch: vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      doCalls.push({ method: request.method, path: url.pathname + url.search });
      if (request.method === "GET") return Response.json({ projects: ownedBots });
      return Response.json({ deleted: true });
    }),
  };
  const env = {
    PLATFORM_DB: platform, PLATFORM_SECRET: secret,
    SPACE_DO: { idFromName: (name: string) => name, get: () => spaceStub },
  } as never;
  const leave = async (actor: string) => spacesWorker.fetch(new Request("https://spaces.test/spaces/s1/leave", {
    method: "POST",
    headers: { "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor, "x-naelao-role": "product_end_user",
      "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
  }), env);
  const rows = () => (db.prepare("SELECT end_user_id FROM space_members ORDER BY end_user_id").all() as Array<{ end_user_id: string }>).map(r => r.end_user_id);
  const audits = () => db.prepare("SELECT event_type,actor_id FROM audit_log").all() as Array<{ event_type: string; actor_id: string }>;
  return { leave, rows, audits, doCalls };
}

describe("POST /spaces/:spaceId/leave", () => {
  it("lets a member leave, writes one audit row and projects the removal to the Space DO", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    const response = await h.leave("bob");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ left: true, space_id: "s1", projection: "applied" });
    expect(h.rows()).toEqual(["owner"]);
    expect(h.audits()).toEqual([expect.objectContaining({ event_type: "space_member_left", actor_id: "bob" })]);
    expect(h.doCalls.map(c => `${c.method} ${c.path}`)).toEqual([
      expect.stringContaining("GET /members/bob/owned-projects"),
      expect.stringContaining("DELETE /members/bob"),
    ]);
  });

  it("refuses the last active owner and changes nothing", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    const response = await h.leave("owner");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error_code: "last_owner_required" });
    expect(h.rows()).toEqual(["bob", "owner"]);
    expect(h.audits()).toEqual([]);
  });

  it("lists owned bots and keeps the membership when the member still owns them", async () => {
    const bot = { id: "p1", name: "Support bot" };
    const h = await harness([["owner", "owner"], ["bob", "member"]], [bot]);
    const response = await h.leave("bob");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error_code: "owned_bots_block_leave", bots: [bot] });
    expect(h.rows()).toEqual(["bob", "owner"]);
    expect(h.doCalls.some(c => c.method === "DELETE")).toBe(false);
  });

  it("refuses a caller who is not a product end user", async () => {
    const h = await harness([["owner", "owner"], ["bob", "member"]]);
    const response = await spacesWorker.fetch(new Request("https://spaces.test/spaces/s1/leave", {
      method: "POST",
      headers: { "x-naelao-tenant-id": "t1", "x-naelao-user-id": "bob", "x-naelao-role": "builder",
        "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
    }), { PLATFORM_DB: undefined, PLATFORM_SECRET: secret } as never);
    expect(response.status).toBe(403);
    expect(h.rows()).toEqual(["bob", "owner"]);
  });
});
