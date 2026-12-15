import { describe, it, expect } from "vitest";
import spacesWorker from "../../workers/spaces/src/index.js";
import { SpaceDO } from "../../workers/spaces/src/do/SpaceDO.js";
import { mintInternalToken } from "@naelao/http";
import { makeStatefulDoNamespace } from "./helpers/fake-do-namespace.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

// Space-scoped tunnel access: an end-user member can grant the assistant access to THEIR OWN
// machine — but only within the Space they actually belong to, and only their own grants are
// visible to them (directory paths are sensitive). requireInternalHmac alone (Phase M's original
// gate) doesn't provide this: naelao-router mints that same token for EVERY authenticated
// request it proxies, builder JWT or product_end_user alike, so without requireSpaceMembership
// any end user of ANY Space under the same owning tenant could reach another Space's grants.

const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const PLATFORM_SECRET = "test-platform-secret";

// resolveEndUserSpaceRole (workers/spaces/src/space-auth.ts) reads product_end_users and spaces.product_id.
const PRODUCT_END_USERS_SQL = `CREATE TABLE product_end_users (product_space_id TEXT NOT NULL, end_user_id TEXT NOT NULL, erasure_started_at TEXT, deleted_at TEXT, PRIMARY KEY (product_space_id, end_user_id));`;
const SPACES_TABLE_SQL = `
  CREATE TABLE spaces (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
    name TEXT NOT NULL DEFAULT '', spacetype_id TEXT NOT NULL DEFAULT 'launchpad',
    config_json TEXT NOT NULL DEFAULT '{}', parent_space_id TEXT, product_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')), created_by TEXT
  );
`;
const SPACE_MEMBERS_SQL = `
  CREATE TABLE space_members (
    id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, end_user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member', suspended_at TEXT
  );
`;

function makeEnv() {
  const fakeDb = createFakeD1([SPACES_TABLE_SQL, SPACE_MEMBERS_SQL, PRODUCT_END_USERS_SQL]);
  fakeDb.db.exec("INSERT INTO spaces (id, tenant_id, status, name) VALUES ('space-1', 'tenant-1', 'active', 'Team Space')");
  fakeDb.db.exec("INSERT INTO space_members (id, space_id, tenant_id, end_user_id, role) VALUES ('m1', 'space-1', 'tenant-1', 'alice', 'owner')");
  fakeDb.db.exec("INSERT INTO space_members (id, space_id, tenant_id, end_user_id, role) VALUES ('m2', 'space-1', 'tenant-1', 'alice-member', 'member')");
  return {
    PLATFORM_SECRET,
    ENVIRONMENT: "test",
    SPACE_DO: makeStatefulDoNamespace(SpaceDO),
    PLATFORM_DB: fakeDb,
  };
}

async function endUserHeaders(tenantId: string, endUserId: string): Promise<Record<string, string>> {
  const token = await mintInternalToken(PLATFORM_SECRET, tenantId);
  return {
    "content-type": "application/json",
    "x-naelao-tenant-id": tenantId,
    "x-naelao-internal-token": token,
    "x-naelao-role": "product_end_user",
    "x-naelao-user-id": endUserId,
  };
}

function req(path: string, headers: Record<string, string>, init?: RequestInit): Request {
  return new Request(`https://spaces.naelao.com${path}`, { ...init, headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) } });
}

describe("local-grants — Space membership gate", () => {
  it("an admin member of the Space can create a grant for their own machine", async () => {
    const env = makeEnv();
    const headers = await endUserHeaders("tenant-1", "alice");
    const res = await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", headers, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/home/alice/repo" }) }),
      env as never, execCtx
    );
    expect(res.status).toBe(201);
  });

  it("a plain member (not admin) cannot create a grant", async () => {
    const env = makeEnv();
    const headers = await endUserHeaders("tenant-1", "alice-member");
    const res = await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", headers, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/home/alice-member/repo" }) }),
      env as never, execCtx
    );
    expect(res.status).toBe(403);
  });

  it("CRITICAL: a non-member cannot create or list grants for this one", async () => {
    const env = makeEnv();
    const bobHeaders = await endUserHeaders("tenant-1", "space-outsider");
    const createRes = await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", bobHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/home/bob/repo" }) }),
      env as never, execCtx
    );
    expect(createRes.status).toBe(403);

    const listRes = await spacesWorker.fetch(req("/spaces/space-1/local-grants", bobHeaders), env as never, execCtx);
    expect(listRes.status).toBe(403);
  });

  it("a member only ever sees their OWN grants, never another member's", async () => {
    const env = makeEnv();
    const aliceHeaders = await endUserHeaders("tenant-1", "alice");
    await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", aliceHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/home/alice/repo" }) }),
      env as never, execCtx
    );

    // alice-member has no grants of their own — the list must come back empty, not alice's.
    const memberHeaders = await endUserHeaders("tenant-1", "alice-member");
    const listRes = await spacesWorker.fetch(req("/spaces/space-1/local-grants", memberHeaders), env as never, execCtx);
    expect(listRes.status).toBe(200);
    const body = await listRes.json<{ data: unknown[] }>();
    expect(body.data).toEqual([]);
  });

  it("a builder JWT-style caller (no x-naelao-role) is unaffected — sees the whole space's grants", async () => {
    const env = makeEnv();
    const token = await mintInternalToken(PLATFORM_SECRET, "tenant-1");
    const aliceHeaders = await endUserHeaders("tenant-1", "alice");
    await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", aliceHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/home/alice/repo" }) }),
      env as never, execCtx
    );

    const builderHeaders = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-internal-token": token };
    const listRes = await spacesWorker.fetch(req("/spaces/space-1/local-grants", builderHeaders), env as never, execCtx);
    expect(listRes.status).toBe(200);
    const body = await listRes.json<{ data: Array<{ user_id: string }> }>();
    expect(body.data.map((g) => g.user_id)).toEqual(["alice"]);
  });

  it("a member (not admin) CAN mint a local-tunnel connect token for their own machine", async () => {
    const env = makeEnv();
    const headers = await endUserHeaders("tenant-1", "alice-member");
    const res = await spacesWorker.fetch(req("/spaces/space-1/local-tunnel/connect-token", headers, { method: "POST" }), env as never, execCtx);
    expect(res.status).toBe(200);
    const body = await res.json<{ user_id: string }>();
    expect(body.user_id).toBe("alice-member");
  });

  it("a non-member cannot mint a connect token for someone else's Space", async () => {
    const env = makeEnv();
    const bobHeaders = await endUserHeaders("tenant-1", "space-outsider");
    const res = await spacesWorker.fetch(req("/spaces/space-1/local-tunnel/connect-token", bobHeaders, { method: "POST" }), env as never, execCtx);
    expect(res.status).toBe(403);
  });

  // Phase 5 plugins/skills batch — a project-scoped Local Machine side-panel tab needs ?project_id=
  // to show only what would actually apply to a run in THAT project (its own grants plus every
  // space-wide one — mirrors local-machine.ts's own grant-resolution rule exactly).
  it("?project_id= returns this project's own grants PLUS space-wide ones, never a different project's", async () => {
    const env = makeEnv();
    const aliceHeaders = await endUserHeaders("tenant-1", "alice"); // POST uses the CALLER's own identity, not a body field
    await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", aliceHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/space-wide" }) }),
      env as never, execCtx
    );
    await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", aliceHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/proj-a-only", project_id: "proj-a" }) }),
      env as never, execCtx
    );
    await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", aliceHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/proj-b-only", project_id: "proj-b" }) }),
      env as never, execCtx
    );

    const token = await mintInternalToken(PLATFORM_SECRET, "tenant-1");
    const builderHeaders = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-internal-token": token };
    const res = await spacesWorker.fetch(req("/spaces/space-1/local-grants?project_id=proj-a", builderHeaders), env as never, execCtx);
    expect(res.status).toBe(200);
    const body = await res.json<{ data: Array<{ directory: string | null }> }>();
    const dirs = body.data.map((g) => g.directory).sort();
    expect(dirs).toEqual(["/proj-a-only", "/space-wide"]); // proj-b's own grant never leaks in
  });

  it("omitting ?project_id= keeps the whole-space view unchanged (Space detail page's own use)", async () => {
    const env = makeEnv();
    const aliceHeaders = await endUserHeaders("tenant-1", "alice");
    await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", aliceHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/proj-a-only", project_id: "proj-a" }) }),
      env as never, execCtx
    );
    await spacesWorker.fetch(
      req("/spaces/space-1/local-grants", aliceHeaders, { method: "POST", body: JSON.stringify({ grant_type: "read", directory: "/proj-b-only", project_id: "proj-b" }) }),
      env as never, execCtx
    );

    const token = await mintInternalToken(PLATFORM_SECRET, "tenant-1");
    const builderHeaders = { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-internal-token": token };
    const res = await spacesWorker.fetch(req("/spaces/space-1/local-grants", builderHeaders), env as never, execCtx);
    const body = await res.json<{ data: Array<{ directory: string | null }> }>();
    expect(body.data.length).toBe(2); // everything, regardless of project
  });
});
