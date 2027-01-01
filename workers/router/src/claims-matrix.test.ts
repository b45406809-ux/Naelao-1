// D21-05: every non-JWT credential the router accepts, in every state, plus seeded fuzz of the two
// path matchers that decide which routes an agent key or a product session can reach at all.
import { DESK_COOKIE } from "@naelao/http";
import { describe, expect, it } from "vitest";
import { app, matchAgentSpacePath, matchProductEndUserPath, type Env } from "./index";

type State = "valid" | "expired" | "revoked" | "other-scope";
const STATES: State[] = ["valid", "expired", "revoked", "other-scope"];
const hex = (n: number) => n.toString(16).padStart(32, "0");

/** A credential store standing in for the Spaces verify endpoints: it answers for exactly the
 *  space/product the router asks about, so a router that sent the wrong id would be caught. */
function harness(record: { state: State; scope: string }, options: { member?: boolean; businessProduct?: string } = {}) {
  const forwarded: Request[] = [];
  const asked: Array<Record<string, unknown>> = [];
  const SPACES_WORKER = { fetch: async (request: Request) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/internal/")) { forwarded.push(request); return Response.json({ ok: true }); }
    const body = await request.json() as Record<string, unknown>;
    asked.push(body);
    const scope = (body.spaceId ?? body.productId) as string | undefined;
    const valid = record.state !== "expired" && record.state !== "revoked" && (scope === undefined || scope === record.scope);
    return Response.json(valid ? { valid, tenant_id: "tenant-1", agent_id: "agent-1", approval_mode: "yolo", scopes: ["a:read"] } : { valid });
  } };
  const PLATFORM_DB = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ first: async () => {
    if (sql.includes("FROM product_end_users")) return { erasure_started_at: null };
    if (sql.includes("FROM orgs")) return { status: "active" };
    if (sql.includes("space_members")) return { product_id: options.businessProduct ?? null, member: options.member ? 1 : 0 };
    if (sql.includes("FROM products")) return { id: args[0] };
    return null;
  } }) }) };
  const env = {
    ENVIRONMENT: "test", JWT_SECRET: "jwt-secret", PLATFORM_SECRET: "platform-secret",
    CORS_ALLOWLIST: "https://app.naelao.com", SPACES_WORKER, PLATFORM_DB,
  } as unknown as Env;
  return { env, forwarded, asked };
}

let serial = 0;
/** A fresh token per case: a verified product session is cached for a few seconds. */
const next = () => ++serial;

const cookie = (token: string, expiresAt: string) =>
  `${DESK_COOKIE}=${btoa(JSON.stringify({ token, userId: "user-1", productId: "space-a", spaceId: "space-a", expiresAt }))}`;

const credentials: Record<string, { role: string; path: string; headers: (state: State) => Record<string, string> }> = {
  "builder key": { role: "team_api_key", path: "/v1/builder/products", headers: () => ({ authorization: `Bearer nbk_${hex(next())}` }) },
  "agent key": { role: "agent", path: "/v1/spaces/space-a/projects", headers: () => ({ authorization: `Bearer nak_${next()}` }) },
  "product session": { role: "product_end_user", path: "/v1/spaces/space-a/projects", headers: () => ({ authorization: `Bearer nps_${next()}`, "x-naelao-end-user-id": "user-1" }) },
  "desk cookie": { role: "product_end_user", path: "/v1/spaces/space-a/projects", headers: (state) => ({ cookie: cookie(`nps_${next()}`, new Date(Date.now() + (state === "expired" ? -1_000 : 60_000)).toISOString()) }) },
};

describe("D21-05 claims matrix", () => {
  for (const [name, credential] of Object.entries(credentials)) {
    for (const state of STATES) {
      it(`${name}: ${state}`, async () => {
        // "other-scope": the credential belongs to another space/product. A team key has no space,
        // so its wrong scope is a route outside team administration.
        const h = harness({ state, scope: state === "other-scope" ? "space-b" : "space-a" });
        const path = state === "other-scope" && name === "builder key" ? "/v1/spaces/space-a/projects" : credential.path;
        const response = await app.request(path, { headers: credential.headers(state) }, h.env);
        if (state !== "valid") {
          expect(response.status).toBe(401);
          expect(h.forwarded).toHaveLength(0);
          return;
        }
        expect(response.status).toBe(200);
        expect(h.forwarded).toHaveLength(1);
        expect(h.forwarded[0]!.headers.get("x-naelao-role")).toBe(credential.role);
        expect(h.forwarded[0]!.headers.get("x-naelao-tenant-id")).toBe("tenant-1");
      });
    }
  }

  it("ignores identity headers sent alongside a valid credential", async () => {
    for (const credential of Object.values(credentials)) {
      const h = harness({ state: "valid", scope: "space-a" });
      await app.request(credential.path, { headers: { ...credential.headers("valid"), "x-naelao-role": "owner", "x-naelao-tenant-id": "tenant-evil" } }, h.env);
      expect(h.forwarded[0]!.headers.get("x-naelao-role")).toBe(credential.role);
      expect(h.forwarded[0]!.headers.get("x-naelao-tenant-id")).toBe("tenant-1");
    }
  });

  it("refuses an agent key on the credential store and a product session on an unlisted route", async () => {
    for (const [name, path] of [["agent key", "/v1/spaces/space-a/credentials"], ["agent key", "/v1/spaces/space-a/%63redentials"], ["product session", "/v1/spaces/space-a/credentials"], ["desk cookie", "/v1/builder/products"]] as const) {
      const h = harness({ state: "valid", scope: "space-a" });
      const response = await app.request(path, { headers: credentials[name]!.headers("valid") }, h.env);
      expect(response.status, `${name} ${path}`).toBe(401);
      expect(h.forwarded).toHaveLength(0);
    }
  });

  it("closes a business Space to a product session that is not a member", async () => {
    for (const member of [false, true]) {
      const h = harness({ state: "valid", scope: "space-a" }, { businessProduct: "product-9", member });
      const response = await app.request("/v1/spaces/space-a/projects", { headers: credentials["product session"]!.headers("valid") }, h.env);
      expect(response.status).toBe(member ? 200 : 403);
    }
  });

  it("requires an allowed origin for a desk cookie on a write", async () => {
    for (const [origin, status] of [[undefined, 401], ["https://evil.example", 401], ["https://app.naelao.com", 200]] as const) {
      const h = harness({ state: "valid", scope: "space-a" });
      const headers = { ...credentials["desk cookie"]!.headers("valid"), ...(origin ? { origin } : {}) };
      expect((await app.request("/v1/spaces/space-a/projects", { method: "POST", headers }, h.env)).status).toBe(status);
    }
  });
});

function seeded(seed: number) {
  let state = seed >>> 0;
  return (n: number) => { // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}
const FUZZ_CASES = 50_000;

/** Reference for matchAgentSpacePath, by segments: /[v1/]spaces/{id}[/...], never the credential store. */
function referenceAgentSpace(path: string): string | null {
  const segments = path.split("/").slice(1);
  if (segments[0] === "v1") segments.shift();
  const [root, id, child] = segments;
  return root === "spaces" && id && child !== "credentials" ? id : null;
}

/** Product-session reference table: `{s}` is the Space, `*` any one segment. */
const REACHABLE = [
  "/spaces/{s}/sessions", "/spaces/{s}/sessions/*/messages", "/spaces/{s}/projects", "/spaces/{s}/projects/*",
  "/spaces/{s}/threads/*", "/spaces/{s}/my-spaces", "/spaces/{s}/usage", "/spaces/{s}/memberships/*",
  "/spaces/{s}/kb/documents", "/spaces/{s}/kb/search", "/spaces/{s}/bots/*", "/spaces/{s}/scheduled-jobs/*",
  "/spaces/{s}/connectors/status", "/spaces/{s}/model-config", "/spaces/{s}/ws-ticket", "/spaces/{s}/notifications",
  "/spaces/{s}/product-users/me", "/spaces/{s}/api-keys", "/spaces/{s}/audit-log", "/spaces/{s}/default-language",
  "/spaces/{s}/incident-alerts",
  "/spaces/{s}/assistant/files/*/*", "/spaces/{s}/projects/*/workspace/files/*",
];
const UNREACHABLE = [
  "/spaces/{s}", "/spaces", "/spaces/{s}/credentials", "/spaces/{s}/credentials/*", "/spaces/{s}/domains",
  "/spaces/{s}/kb/upload", "/spaces/{s}/connectors", "/spaces/{s}/end-users",
  "/spaces/{s}/product-users", "/spaces/{s}/product-users/*", "/spaces/{s}/projects/*/spend", "/builder/products",
  "/builder/api-keys", "/billing/checkout", "/credentials", "/evals",
];

describe("D21-05 path fuzz", () => {
  it(`matchAgentSpacePath agrees with the reference on ${FUZZ_CASES} seeded paths`, () => {
    const random = seeded(0x21_05);
    const words = ["", "v1", "v2", "spaces", "Spaces", "space-a", "s2", "credentials", "credentials-x", "Credentials", "projects", "..", ".", "%2F", "a b", "spacesx"];
    const mismatches: string[] = [];
    let matched = 0;
    for (let i = 0; i < FUZZ_CASES; i++) {
      // Bias towards the /spaces/{id}/... shape so the interesting branches are reached often.
      const head = [[], ["spaces"], ["v1", "spaces"], ["v1"]][random(4)]!;
      const path = `/${[...head, ...Array.from({ length: random(5) }, () => words[random(words.length)]!)].join("/")}`;
      const actual = matchAgentSpacePath(path);
      if (actual !== null) matched++;
      if (actual !== referenceAgentSpace(path)) mismatches.push(path);
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
    expect(matched).toBeGreaterThan(5_000);
  });

  it(`matchProductEndUserPath agrees with the reference table on ${FUZZ_CASES} seeded paths`, () => {
    const random = seeded(0x50_05);
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789-_";
    const id = () => `x${Array.from({ length: 1 + random(12) }, () => alphabet[random(alphabet.length)]).join("")}`;
    // Changes that must turn any table path into one no product session can reach.
    const breakers: Array<(path: string) => string> = [
      (p) => `/${p}`, (p) => `/internal${p}`, (p) => `/v2${p}`, (p) => `/v1/v1${p}`,
      (p) => p.replace("/spaces", "/Spaces"), (p) => p.replace(/^\/spaces\/[^/]+/, "/spaces/"),
    ];
    const mismatches: string[] = [];
    for (let i = 0; i < FUZZ_CASES; i++) {
      const reachable = random(2) === 0;
      const table = reachable ? REACHABLE : UNREACHABLE;
      const space = id();
      let path = table[random(table.length)]!.replace("{s}", space).replace(/\*/g, id);
      let expected = reachable ? space : null;
      if (random(2) === 0) path = `/v1${path}`;
      if (reachable && random(3) === 0) {
        const broken = breakers[random(breakers.length)]!(path.replace(/^\/v1/, ""));
        if (broken.includes("/spaces") || broken.includes("/Spaces")) { path = broken; expected = null; }
      }
      if (matchProductEndUserPath(path) !== expected) mismatches.push(path);
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
  });
});
