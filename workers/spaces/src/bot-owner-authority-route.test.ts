import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import spacesWorker from "./index.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

const secret = "bot-owner-route-secret";

// The bot "p1" is owned by bob. The fake Space DO serves it as the project GET and records PATCH/DELETE.
async function harness(members: Array<[string, string]>) {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA);
  db.exec("INSERT INTO spaces (id,tenant_id,status) VALUES ('s1','t1','active')");
  for (const [id, role] of members) {
    db.prepare("INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role) VALUES (?,?,?,?,?)").run(`m-${id}`, "s1", "t1", id, role);
  }
  const doCalls: Array<{ method: string; path: string; body?: string }> = [];
  const spaceStub = {
    fetch: vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      const body = request.method === "GET" ? undefined : await request.text();
      doCalls.push({ method: request.method, path: url.pathname + url.search, body });
      if (request.method === "GET") return Response.json({ id: "p1", space_id: "s1", name: "Support bot", owner_user_id: "bob" });
      return Response.json({ id: "p1", updated: true });
    }),
  };
  const env = {
    PLATFORM_DB: platform, PLATFORM_SECRET: secret,
    SPACE_DO: { idFromName: (name: string) => name, get: () => spaceStub },
  } as never;
  const endUserRequest = async (method: string, actor: string, body?: unknown) => spacesWorker.fetch(new Request("https://spaces.test/spaces/s1/projects/p1", {
    method,
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor, "x-naelao-role": "product_end_user",
      "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  return { endUserRequest, doCalls };
}

const writes = (calls: Array<{ method: string }>) => calls.filter(c => c.method !== "GET");

describe("PATCH /spaces/:spaceId/projects/:projectId — bot owner authority (D03.M1.3)", () => {
  it("lets the bot owner edit their own bot although they are a plain member", async () => {
    const h = await harness([["bob", "member"], ["carol", "member"]]);
    const response = await h.endUserRequest("PATCH", "bob", { name: "Renamed" });
    expect(response.status).toBe(200);
    expect(writes(h.doCalls)).toEqual([expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "Renamed" }) })]);
  });

  it("refuses another plain member and forwards nothing", async () => {
    const h = await harness([["bob", "member"], ["carol", "member"]]);
    const response = await h.endUserRequest("PATCH", "carol", { name: "Mine now" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error_code: "bot_owner_required" });
    expect(writes(h.doCalls)).toEqual([]);
  });

  it("lets a Space admin change oversight fields only", async () => {
    const h = await harness([["bob", "member"], ["dana", "admin"]]);
    expect((await h.endUserRequest("PATCH", "dana", { max_threads: 5 })).status).toBe(200);
    const refused = await h.endUserRequest("PATCH", "dana", { name: "Admin rename", max_threads: 5 });
    expect(refused.status).toBe(403);
    expect(writes(h.doCalls)).toHaveLength(1);
  });

  it("refuses malformed bodies from a plain member without forwarding them", async () => {
    const h = await harness([["bob", "member"], ["carol", "member"]]);
    const response = await h.endUserRequest("PATCH", "carol", "not-json-object");
    expect(response.status).toBe(403);
    expect(writes(h.doCalls)).toEqual([]);
  });

  it("refuses an actor who has left the Space, even the recorded owner", async () => {
    const h = await harness([["carol", "member"]]);
    const response = await h.endUserRequest("PATCH", "bob", { name: "Ghost edit" });
    expect(response.status).toBe(403);
    expect(writes(h.doCalls)).toEqual([]);
  });
});

describe("DELETE /spaces/:spaceId/projects/:projectId — bot owner authority (D03.M1.3)", () => {
  it("refuses a plain member who does not own the bot before any write", async () => {
    const h = await harness([["bob", "member"], ["carol", "member"]]);
    const response = await h.endUserRequest("DELETE", "carol", { confirm: true });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error_code: "space_admin_required" });
    expect(writes(h.doCalls)).toEqual([]);
  });
});
