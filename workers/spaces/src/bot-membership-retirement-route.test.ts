import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import spacesWorker from "./index.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

// D03.W3: bots have one owner. Adding or removing a bot member is retired at the Space route, so the
// refusal must come before any Durable Object write is forwarded and must not depend on the caller's role.
const secret = "bot-membership-retirement-secret";

async function harness(members: Array<[string, string]>) {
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
      if (request.method === "GET") return Response.json({ data: [{ user_id: "bob", role: "owner" }], count: 1 });
      return Response.json({ ok: true }, { status: 200 });
    }),
  };
  const env = {
    PLATFORM_DB: platform, PLATFORM_SECRET: secret,
    SPACE_DO: { idFromName: (name: string) => name, get: () => spaceStub },
  } as never;
  const request = async (method: string, path: string, actor: string, body?: unknown) => spacesWorker.fetch(new Request(`https://spaces.test${path}`, {
    method,
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-user-id": actor, "x-naelao-role": "product_end_user",
      "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  return { request, doCalls };
}

const writes = (calls: Array<{ method: string }>) => calls.filter(c => c.method !== "GET");

describe("project member writes are retired (D03.W3)", () => {
  it("refuses POST /projects/:pid/members with 410 for a Space admin and forwards nothing", async () => {
    const h = await harness([["bob", "member"], ["dana", "admin"]]);
    const response = await h.request("POST", "/spaces/s1/projects/p1/members", "dana", { user_id: "carol", role: "editor" });
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual(expect.objectContaining({ error_code: "project_membership_retired" }));
    expect(writes(h.doCalls)).toEqual([]);
  });

  it("refuses POST /projects/:pid/members with 410 for a plain member too, not 403", async () => {
    const h = await harness([["bob", "member"], ["carol", "member"]]);
    const response = await h.request("POST", "/spaces/s1/projects/p1/members", "carol", { user_id: "carol", role: "editor" });
    expect(response.status).toBe(410);
    expect(writes(h.doCalls)).toEqual([]);
  });

  it("refuses DELETE /projects/:pid/members/:userId with 410 and forwards nothing", async () => {
    const h = await harness([["bob", "member"], ["dana", "admin"]]);
    const response = await h.request("DELETE", "/spaces/s1/projects/p1/members/bob", "dana");
    expect(response.status).toBe(410);
    expect(writes(h.doCalls)).toEqual([]);
  });

  it("keeps GET /projects/:pid/members readable for a Space member", async () => {
    const h = await harness([["bob", "member"], ["carol", "member"]]);
    const response = await h.request("GET", "/spaces/s1/projects/p1/members", "carol");
    expect(response.status).toBe(200);
    expect(h.doCalls.map(c => c.method)).toEqual(["GET"]);
  });
});
