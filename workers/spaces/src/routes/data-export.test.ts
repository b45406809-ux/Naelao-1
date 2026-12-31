import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { sqliteD1, PLATFORM_SCHEMA } from "../sqlite-d1-test-helpers.js";
import { handleDataExport } from "../data-export-store.js";
import { seededStorage } from "../data-export-test-helpers.js";
import { sweepDataExports } from "../data-export-job.js";
import { deletionIsDue, sweepAccountDeletions } from "../account-deletion.js";
import { registerDataExportRoutes } from "./data-export.js";

const SECRET = "export-test-secret";
const DAY = 86_400_000;

function fakeR2() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, value: Uint8Array | string) { objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value)); },
    async get(key: string) { const v = objects.get(key); return v ? { body: new Response(v).body, size: v.length, arrayBuffer: async () => v.slice().buffer } : null; },
    async delete(keys: string | string[]) { for (const k of [keys].flat()) objects.delete(k); },
    async list({ prefix }: { prefix: string }) { return { truncated: false, objects: [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.length })) }; },
    async createMultipartUpload(key: string) {
      const parts: Uint8Array[] = [];
      return {
        async uploadPart(n: number, data: Uint8Array) { parts[n - 1] = data.slice(); return { partNumber: n, etag: `${n}` }; },
        async complete() { objects.set(key, new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer())); },
        async abort() {},
      };
    },
  };
}

function unzip(bytes: Uint8Array): Record<string, string> {
  const buf = Buffer.from(bytes), out: Record<string, string> = {};
  const end = buf.length - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  let at = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const size = buf.readUInt32LE(at + 20), nameLength = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString();
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out[name] = inflateRawSync(buf.subarray(start, start + size)).toString();
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

function setup() {
  const migration = readFileSync(join(__dirname, "../../../../infra/migrations/0375_data_export_account_deletion.sql"), "utf8");
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA + migration + `
    CREATE TABLE usage_events (id TEXT, org_id TEXT, space_id TEXT, project_id TEXT, event_type TEXT, quantity INTEGER, unit TEXT, cost_credits INTEGER, provider TEXT, model_id TEXT, payer_user_id TEXT, bot_owner_id TEXT, recorded_at TEXT);
    CREATE TABLE scheduled_jobs (id TEXT, space_id TEXT, tenant_id TEXT, project_id TEXT, name TEXT, cron_expression TEXT, script_name TEXT, params TEXT, enabled INTEGER, created_at TEXT, created_by_user_id TEXT);
    CREATE TABLE artifacts (id TEXT, session_id TEXT, space_id TEXT, tenant_id TEXT, name TEXT, content_type TEXT, size_bytes INTEGER, r2_key TEXT, created_at TEXT);
    CREATE TABLE kb_documents (id TEXT, space_id TEXT, tenant_id TEXT, project_id TEXT, title TEXT, created_at TEXT);
    CREATE TABLE kb_chunks (id TEXT, tenant_id TEXT, space_id TEXT, document_id TEXT, chunk_index INTEGER, content TEXT, deleted_at TEXT);
    INSERT INTO kb_documents (id, space_id, tenant_id, title) VALUES ('d1','s1','t1','Handbook');
    INSERT INTO kb_chunks VALUES ('c1','t1','s1','d1',0,'KNOWLEDGE-PART-ONE',NULL), ('c2','t1','s1','d1',1,'KNOWLEDGE-GONE','2026-01-01');
    INSERT INTO spaces (id, tenant_id, product_id) VALUES ('s1','t1','s1'), ('other','t2','other');
    INSERT INTO product_end_users (product_space_id, end_user_id) VALUES ('s1','alex'), ('s1','sam');
    INSERT INTO space_members (id, space_id, tenant_id, end_user_id, role) VALUES ('1','s1','t1','alex','owner'), ('2','s1','t1','sam','member'), ('3','s1','t1','kim','owner');
    INSERT INTO usage_events (id, org_id, space_id, event_type, quantity, payer_user_id) VALUES ('u-alex','t1','s1','message',1,'alex'), ('u-sam','t1','s1','message',1,'sam');
    INSERT INTO scheduled_jobs (id, space_id, tenant_id, project_id, name, created_by_user_id) VALUES ('j1','s1','t1','alex-bot','ALEX-JOB','alex'), ('j2','s1','t1','sam-bot','SAM-JOB','sam');
  `);
  const storage = seededStorage();
  const bucket = fakeR2(), scripts = fakeR2(), artifacts = fakeR2();
  scripts.objects.set("spaces/s1/projects/alex-bot/workspace/notes.md", new TextEncoder().encode("ALEX-WORKSPACE"));
  scripts.objects.set("spaces/s1/projects/sam-bot/workspace/notes.md", new TextEncoder().encode("SAM-WORKSPACE"));
  const memory: Array<Record<string, any>> = [];
  const agents = { fetch: vi.fn(async (request: Request) => {
    const body = await request.json() as Record<string, any>;
    memory.push(body);
    return Response.json({ data: body.action === "export" && body.base ? [{ source: "bot:naelao-agent", episodic: [{ text: "SESSION-NOTE" }] }] : [] });
  }) };
  const billing = { fetch: vi.fn(async (_request: Request) => Response.json({ subscription: { plan_tier: "BILLING-GROWTH" } })) };
  const env = { PLATFORM_DB: platform, PLATFORM_SECRET: SECRET, EXPORTS_BUCKET: bucket, SCRIPTS_R2: scripts, ARTIFACT_R2_BUCKET: artifacts,
    AGENTS_WORKER: agents, BILLING_WORKER: billing } as never;
  const eraseAccount = vi.fn(async () => true);
  const deps = {
    spaceStub: async () => ({ fetch: async (request: Request) => new URL(request.url).pathname === "/product-user-micro-app-archives"
      ? Response.json({ snapshots: [{ rows: `MICRO-APP-${request.headers.get("x-naelao-user-id")}` }], omissions: {} })
      : handleDataExport(storage.sql as never, request, SECRET) }),
    resolveProduct: async (_env: unknown, spaceId: string) => spaceId === "s1" ? { id: "s1", tenant_id: "t1" } : null,
    eraseAccount,
  };
  const app = new Hono<{ Bindings: never }>();
  registerDataExportRoutes(app as never, deps as never);
  const waits: Promise<unknown>[] = [];
  const call = async (method: string, path: string, user = "alex", tenant = "t1", body?: unknown) => {
    const request = await signInternalRequest(new Request(`http://spaces/spaces/s1/product-users/me${path}`, {
      method, headers: { "x-naelao-tenant-id": tenant, "x-naelao-user-id": user, "x-naelao-role": "product_end_user", "x-naelao-internal-token": await mintInternalToken(SECRET, tenant) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), SECRET);
    const res = await app.fetch(request, env, { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} } as never);
    await Promise.all(waits.splice(0));
    return res;
  };
  /** What the cron does: exports are built there, not after the request. */
  const build = () => sweepDataExports(env, deps as never);
  return { db, env, bucket, scripts, deps, call, build, eraseAccount, agents, billing, memory };
}

describe("data export jobs", () => {
  it("builds a zip of the caller's data and serves it only to them until it expires", async () => {
    const { call, build, env, deps, bucket } = setup();
    const made = await call("POST", "/data-exports", "alex", "t1", { scope: "user" });
    expect(made.status).toBe(202);
    const { id } = await made.json() as { id: string };
    expect((await (await call("GET", "/data-exports")).json() as { data: Array<{ status: string }> }).data[0]!.status).toBe("queued");
    await build();
    const listed = await (await call("GET", "/data-exports")).json() as { data: Array<{ id: string; status: string }> };
    expect(listed.data).toMatchObject([{ id, status: "ready" }]);
    const res = await call("GET", `/data-exports/${id}/download`);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const files = unzip(new Uint8Array(await res.arrayBuffer()));
    const all = JSON.stringify(files);
    for (const own of ["ALEX-SECRET-CHAT", "ALEX-PRIVATE-FACT", "ALEX-FILE", "ALEX-WORKSPACE", "ALEX-JOB", "u-alex"]) expect(all).toContain(own);
    for (const other of ["SAM-SECRET-CHAT", "SAM-PRIVATE-FACT", "SAM-FILE", "SAM-WORKSPACE", "SAM-JOB", "u-sam"]) expect(all).not.toContain(other);
    expect(Object.keys(files)).toContain("manifest.json");

    expect((await call("GET", `/data-exports/${id}/download`, "sam")).status).toBe(404);
    expect((await call("GET", `/data-exports/${id}/download`, "alex", "t2")).status).toBe(404);
    expect((await (await call("GET", "/data-exports", "sam")).json() as { data: unknown[] }).data).toEqual([]);
    await sweepDataExports(env, deps as never, Date.now() + 8 * DAY);
    expect((await call("GET", `/data-exports/${id}/download`)).status).toBe(410);
    expect(bucket.objects.size).toBe(0);
  });

  it("puts app data, session memory, billing status and knowledge contents in the zip", async () => {
    const { call, build } = setup();
    const personal = await (await call("POST", "/data-exports", "alex", "t1", { scope: "user" })).json() as { id: string };
    await build();
    const mine = unzip(new Uint8Array(await (await call("GET", `/data-exports/${personal.id}/download`)).arrayBuffer()));
    expect(mine["billing-status.json"]).toContain("BILLING-GROWTH");
    expect(mine["spaces/s1/micro-apps.json"]).toContain("MICRO-APP-alex");
    expect(mine["spaces/s1/memory/sessions-1.json"]).toContain("SESSION-NOTE");
    const whole = await (await call("POST", "/data-exports", "alex", "t1", { scope: "space" })).json() as { id: string };
    await build();
    const files = unzip(new Uint8Array(await (await call("GET", `/data-exports/${whole.id}/download`)).arrayBuffer()));
    const all = JSON.stringify(files);
    expect(all).toContain("KNOWLEDGE-PART-ONE");
    expect(all).not.toContain("KNOWLEDGE-GONE");
  });

  it("says what it could not include instead of leaving it out quietly", async () => {
    const { call, build, billing, agents } = setup();
    billing.fetch.mockResolvedValue(new Response("no", { status: 500 }));
    agents.fetch.mockResolvedValue(new Response("no", { status: 502 }));
    const made = await (await call("POST", "/data-exports", "alex", "t1", { scope: "user" })).json() as { id: string };
    await build();
    const files = unzip(new Uint8Array(await (await call("GET", `/data-exports/${made.id}/download`)).arrayBuffer()));
    expect(files["manifest.json"]).toContain("billing-status");
    expect(files["manifest.json"]).toContain("memory/sessions");
  });

  it("lets only a Space admin export the Space, and stops the download when they stop being one", async () => {
    const { call, build, db } = setup();
    expect((await call("POST", "/data-exports", "sam", "t1", { scope: "space" })).status).toBe(403);
    const { id } = await (await call("POST", "/data-exports", "alex", "t1", { scope: "space" })).json() as { id: string };
    await build();
    const files = unzip(new Uint8Array(await (await call("GET", `/data-exports/${id}/download`)).arrayBuffer()));
    const all = JSON.stringify(files);
    for (const shared of ["sam in shared", "TEAM-FACT", "u-sam"]) expect(all).toContain(shared);
    for (const private_ of ["SAM-SECRET-CHAT", "SAM-PRIVATE-FACT", "SAM-FILE", "SAM-WORKSPACE", "SAM-JOB"]) expect(all).not.toContain(private_);
    db.exec("UPDATE space_members SET role='member' WHERE end_user_id='alex'");
    expect((await call("GET", `/data-exports/${id}/download`)).status).toBe(403);
  });

  it("marks a failed build and keeps no partial file", async () => {
    const { call, build, deps, bucket } = setup();
    deps.spaceStub = async () => ({ fetch: async () => new Response("no", { status: 500 }) });
    await call("POST", "/data-exports", "alex", "t1", { scope: "user" });
    await build();
    const listed = await (await call("GET", "/data-exports")).json() as { data: Array<{ status: string }> };
    expect(listed.data[0]!.status).not.toBe("ready");
    expect(bucket.objects.size).toBe(0);
  });
});

describe("account deletion with a grace period", () => {
  it("schedules 30 days ahead, can be cancelled, and erases nothing before the date", async () => {
    const { call, env, deps, eraseAccount } = setup();
    const made = await (await call("POST", "/deletion")).json() as { status: string; execute_after: string };
    expect(made.status).toBe("scheduled");
    expect(Math.round((Date.parse(made.execute_after) - Date.now()) / DAY)).toBe(30);
    await sweepAccountDeletions(env, deps as never, Date.now() + 29 * DAY);
    expect(eraseAccount).not.toHaveBeenCalled();
    expect((await call("DELETE", "/deletion", "sam")).status).toBe(409);
    expect((await call("DELETE", "/deletion")).status).toBe(200);
    await sweepAccountDeletions(env, deps as never, Date.now() + 31 * DAY);
    expect(eraseAccount).not.toHaveBeenCalled();
    expect(await (await call("GET", "/deletion")).json()).toMatchObject({ status: "cancelled" });
  });

  it("after the date erases legacy runtime files, exports and the account, retrying until it is done", async () => {
    const { call, build, env, deps, eraseAccount, scripts, bucket, memory } = setup();
    await call("POST", "/data-exports", "alex", "t1", { scope: "user" });
    await build();
    memory.length = 0;
    await call("POST", "/deletion");
    eraseAccount.mockResolvedValueOnce(false);
    await sweepAccountDeletions(env, deps as never, Date.now() + 31 * DAY);
    expect(await (await call("GET", "/deletion")).json()).toMatchObject({ status: "running" });
    expect((await call("DELETE", "/deletion")).status).toBe(409);
    await sweepAccountDeletions(env, deps as never, Date.now() + 32 * DAY);
    expect(eraseAccount).toHaveBeenLastCalledWith(env, { tenantId: "t1", spaceId: "s1", userId: "alex" });
    expect(await (await call("GET", "/deletion")).json()).toMatchObject({ status: "completed" });
    expect([...scripts.objects.keys()]).toEqual(["spaces/s1/projects/sam-bot/workspace/notes.md"]);
    expect(bucket.objects.size).toBe(0);
    expect(memory[0]).toMatchObject({ action: "erase", spaceId: "s1", userId: "alex", base: true });
    expect(memory.flatMap((body) => body.sessions)).toEqual(expect.arrayContaining([{ id: "alex-private", own: true }, { id: "shared", own: false }]));
    expect(memory.flatMap((body) => body.sessions.map((session: { id: string }) => session.id))).not.toContain("sam-private");
  });

  it("does not erase the account while session memory cannot be reached", async () => {
    const { call, env, deps, eraseAccount, agents } = setup();
    agents.fetch.mockResolvedValue(new Response("no", { status: 502 }));
    await call("POST", "/deletion");
    await sweepAccountDeletions(env, deps as never, Date.now() + 31 * DAY);
    expect(eraseAccount).not.toHaveBeenCalled();
  });

  it("refuses the only owner of a Space others are in, and waits if that happens during the grace period", async () => {
    const { call, env, deps, eraseAccount, db } = setup();
    db.exec("DELETE FROM space_members WHERE end_user_id='kim'");
    const refused = await call("POST", "/deletion");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error_code: "sole_space_owner", spaces: ["s1"] });
    db.exec("INSERT INTO space_members (id, space_id, tenant_id, end_user_id, role) VALUES ('3','s1','t1','kim','owner')");
    expect((await call("POST", "/deletion")).status).toBe(202);
    db.exec("DELETE FROM space_members WHERE end_user_id='kim'");
    await sweepAccountDeletions(env, deps as never, Date.now() + 31 * DAY);
    expect(eraseAccount).not.toHaveBeenCalled();
    expect(await (await call("GET", "/deletion")).json()).toMatchObject({ status: "scheduled" });
    db.exec("DELETE FROM space_members WHERE end_user_id='sam'");
    await sweepAccountDeletions(env, deps as never, Date.now() + 33 * DAY);
    expect(eraseAccount).toHaveBeenCalled();
  });

  it("is only due for the sweep's own erasure, so a direct call cannot skip the grace period", async () => {
    const { call, env, deps, eraseAccount, db } = setup();
    const due = () => deletionIsDue((env as { PLATFORM_DB: D1Database }).PLATFORM_DB, { tenantId: "t1", productId: "s1", userId: "alex" });
    expect(await due()).toBe(false);
    await call("POST", "/deletion");
    expect(await due()).toBe(false);
    eraseAccount.mockImplementation(async () => { expect(await due()).toBe(true); return true; });
    await sweepAccountDeletions(env, deps as never, Date.now() + 31 * DAY);
    expect(eraseAccount).toHaveBeenCalled();
  });
});
