import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { signJwt } from "@naelao/auth";
import { createFakeD1 } from "../stubs/d1-sqlite";
import { app, type Env } from "../../workers/router/src/index";
import { registerBuilderRoutes } from "../../workers/spaces/src/builder-routes";

// 11.G5 / the console's Incidents page: the real router, its real proxy and the real team gate in the
// Spaces worker decide together. Nothing about who is allowed is stubbed.

const SECRET = "incidents-access-test-secret";
const TEAM = "naelao-team";

function setup() {
  const db = createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY,status TEXT NOT NULL,reseller_status TEXT NOT NULL DEFAULT 'active')",
    `INSERT INTO orgs VALUES('${TEAM}','active','active'),('customer','active','active')`,
    "CREATE TABLE status_incidents(id TEXT PRIMARY KEY,title TEXT,severity TEXT,state TEXT,components_json TEXT,started_at TEXT,resolved_at TEXT,created_at TEXT,updated_at TEXT)",
    "CREATE TABLE status_incident_updates(id TEXT PRIMARY KEY,incident_id TEXT,state TEXT,message TEXT,created_at TEXT)",
    "INSERT INTO status_incidents VALUES('i1','Old','minor','investigating','[\"chat\"]','2027-01-01',NULL,'2027-01-01','2027-01-01')",
    "CREATE TABLE space_incident_subscriptions(tenant_id TEXT,space_id TEXT)",
    "CREATE TABLE spaces(id TEXT,tenant_id TEXT,status TEXT)",
  ]);
  const spaces = new Hono();
  registerBuilderRoutes(spaces);
  const spacesEnv = { PLATFORM_SECRET: SECRET, NAELAO_DASHBOARD_TENANT_ID: TEAM, PLATFORM_DB: db };
  const env = {
    ENVIRONMENT: "test", JWT_SECRET: SECRET, PLATFORM_SECRET: SECRET, PLATFORM_DB: db,
    SPACES_WORKER: { fetch: async (request: Request) => spaces.fetch(request, spacesEnv) },
  } as unknown as Env;
  const count = () => (db.db.prepare("SELECT (SELECT COUNT(*) FROM status_incidents) + (SELECT COUNT(*) FROM status_incident_updates) AS n").get() as { n: number }).n;
  return { env, count };
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const CALLS = [
  ["list", "GET", "/v1/builder/operator/incidents", undefined, 200],
  ["create", "POST", "/v1/builder/operator/incidents", { title: "t", message: "m", severity: "minor", components: ["chat"] }, 201],
  ["update", "POST", "/v1/builder/operator/incidents/i1/updates", { state: "resolved", message: "m" }, 201],
] as const;

async function call(env: Env, who: { tid: string; role: string }, [, method, path, body]: (typeof CALLS)[number]) {
  const token = await signJwt({ sub: "u", tid: who.tid, email: "u@example.test", role: who.role as "owner", scopes: [] }, SECRET);
  return app.request(path, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-naelao-tenant-id": TEAM, "x-naelao-role": "owner" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }, env, ctx);
}

describe("operator incidents through the real router and team gate", () => {
  for (const who of [
    { tid: "customer", role: "owner" }, { tid: TEAM, role: "editor" }, { tid: TEAM, role: "viewer" },
  ]) {
    it(`refuses ${who.role} of ${who.tid} on list, create and update, writing nothing`, async () => {
      const { env, count } = setup();
      for (const request of CALLS) expect((await call(env, who, request)).status, request[0]).toBe(403);
      expect(count()).toBe(1);
    });
  }

  for (const role of ["owner", "admin"]) {
    it(`allows a team ${role}`, async () => {
      const { env } = setup();
      for (const request of CALLS) expect((await call(env, { tid: TEAM, role }, request)).status, request[0]).toBe(request[4]);
    });
  }
});
