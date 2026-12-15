import { afterEach, describe, expect, it } from "vitest";
import { getModelCatalog } from "../../apps/shell/src/lib/model-catalog";
import { PRODUCT_END_USER_PATH_PATTERNS } from "../../workers/router/src/index.js";
import { concretePath, read, sourceFiles } from "./helpers/repo";
import { routerConcreteServes, routerServes, routerServesAnyMethod } from "./helpers/router-routes";

// Shell -> router contract. D-013: the shell asked `/v1/models/catalog` with a product end-user
// session; the router's JWT gate does not accept `nps_` end-user tokens on that path ("Malformed
// JWT"). Product end-user sessions are accepted only on routes listed in PRODUCT_END_USER_PATH_PATTERNS,
// so the path the shell actually sends for an end user must be BOTH a router route and on that list.

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

async function shellWire(fn: () => Promise<unknown>): Promise<string> {
  let seen = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seen = new URL(String(input), "http://shell.test").pathname;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await fn();
  return seen;
}

const endUserAllowed = (path: string) => {
  const stripped = path.replace(/^\/v1(?=\/|$)/, "") || "/";
  return PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(stripped));
};

describe("model catalog route-by-principal (D-013)", () => {
  const endUser = { sessionToken: "nps_test", endUserId: "user-1" };

  it("the shell's end-user catalog call (Space scoped) is a router route accepted for product end users", async () => {
    const wire = await shellWire(() => getModelCatalog(endUser, "space-1"));
    expect(wire).toBe("/v1/spaces/space-1/models/catalog");
    expect(routerServes("GET", wire)).toBe(true);
    expect(endUserAllowed(wire)).toBe(true);
  });

  it("the account-level catalog is builder/team only, so the shell never sends it with an end-user Space", async () => {
    expect(routerServes("GET", "/v1/models/catalog")).toBe(true);
    expect(endUserAllowed("/v1/models/catalog")).toBe(false);
    const wire = await shellWire(() => getModelCatalog(endUser, "space-1"));
    expect(wire).not.toBe("/v1/models/catalog");
  });
});

describe("dictation routes for product sessions (same class as D-013)", () => {
  const endUser = { sessionToken: "nps_test", endUserId: "user-1" };
  // D-027 fixed: the shell sends these with `Authorization: Bearer nps_...` +
  // `x-naelao-end-user-id`, but neither path is in PRODUCT_END_USER_PATH_PATTERNS, so the router
  // falls through to jwtAuth and rejects an nps_ token as "Malformed JWT" (workers/router/src/index.ts:636-760).
  // Works today only for callers whose desk cookie carries a platform JWT. `it.fails` keeps CI green
  // and flips red the moment the allowlist is fixed, prompting removal of `.fails`.
  it("stt-models is reachable with a product end-user session", async () => {
    const { getSttSettings } = await import("../../apps/shell/src/lib/api");
    const wire = await shellWire(() => getSttSettings("space-1", endUser));
    expect(routerServes("GET", wire)).toBe(true);
    expect(endUserAllowed(wire)).toBe(true);
  });
  it("voice/transcribe is reachable with a product end-user session", async () => {
    const { transcribeVoice } = await import("../../apps/shell/src/lib/api");
    const wire = await shellWire(() => transcribeVoice("space-1", new Blob(["x"], { type: "audio/webm" }), endUser).catch(() => undefined));
    expect(routerServes("POST", wire)).toBe(true);
    expect(endUserAllowed(wire)).toBe(true);
  });
});

describe("reachable Space member routes for Product sessions (D-028)", () => {
  const routes = [
    ["GET", "/v1/spaces/space-1/container-installations"],
    ["GET", "/v1/spaces/space-1/shared-extension-apps"],
    ["GET", "/v1/spaces/space-1/shared-extension-catalog"],
    ["GET", "/v1/spaces/space-1/pull-request-cards"],
    ["POST", "/v1/spaces/space-1/projects/project-1/document-nodes/node-1/lease"],
  ] as const;

  it.each(routes)("%s %s is routed to Spaces and accepts Product identity", (method, path) => {
    expect(routerServes(method, path), path).toBe(true);
    expect(endUserAllowed(path), path).toBe(true);
  });

  it("all four handlers retain their downstream member floor and document-node project ACL", () => {
    const spaces = read("workers/spaces/src/index.ts");
    expect(spaces).toContain('app.use("/spaces/:spaceId/shared-extension-apps", requireSpaceMembership({ GET: "member" }))');
    expect(spaces).toContain('app.use("/spaces/:spaceId/shared-extension-catalog", requireSpaceMembership({ GET: "member" }))');
    expect(spaces).toContain('app.use("/spaces/:spaceId/pull-request-cards", requireSpaceMembership({ GET: "member", POST: "member" }))');
    expect(spaces).toContain('app.use("/spaces/:spaceId/projects/:projectId/document-nodes/:nodeId/lease", requireSpaceMembership({ POST: "member" }))');
    const leaseAt = spaces.indexOf('app.post("/spaces/:spaceId/projects/:projectId/document-nodes/:nodeId/lease"');
    const leaseHandler = spaces.slice(leaseAt, leaseAt + 5000);
    expect(leaseAt).toBeGreaterThan(0);
    expect(leaseHandler).toContain('`/projects/${encodeURIComponent(projectId)}?viewer_id=${encodeURIComponent(identity.userId)}`');
    expect(leaseHandler).toMatch(/if\s*\(!access\.ok\)/);
  });

  it("container installation listing stays user-scoped; disabled inventory keeps its management gate", () => {
    const spaces = read("workers/spaces/src/index.ts");
    const routeAt = spaces.indexOf('app.get("/spaces/:spaceId/container-installations"');
    const handler = spaces.slice(routeAt, routeAt + 2500);
    expect(routeAt).toBeGreaterThan(0);
    expect(handler).toContain('verifyInternalToken(c.req.header("x-naelao-internal-token"), tenantId, c.env.PLATFORM_SECRET)');
    expect(handler).toContain('if (c.req.query("include_disabled") === "1")');
    expect(handler).toContain("requireManageableAutomationProject");
    expect(handler).toContain("canExportBlueprint");
    expect(handler).toContain('user_id: userId');
  });
});

describe("shared extension app routes for Product sessions (D-028)", () => {
  const productRoutes = [
    ["GET", "/v1/spaces/space-1/apps/inventory/api/data"],
    ["POST", "/v1/spaces/space-1/apps/inventory/api/data"],
    ["DELETE", "/v1/spaces/space-1/apps/inventory/api/data"],
    ["GET", "/v1/spaces/space-1/apps/inventory/api/storage"],
    ["GET", "/v1/spaces/space-1/apps/inventory/api/settings"],
    ["PATCH", "/v1/spaces/space-1/apps/inventory/api/settings"],
    ["GET", "/v1/spaces/space-1/apps/inventory/api/assistant-voice"],
    ["PATCH", "/v1/spaces/space-1/apps/inventory/api/assistant-voice"],
    ["POST", "/v1/spaces/space-1/apps/inventory/mcp"],
    ["PATCH", "/v1/spaces/space-1/apps/inventory/api/template-setup"],
  ] as const;

  it.each(productRoutes)("%s %s is routed with Product identity", (method, path) => {
    expect(routerServes(method, path), path).toBe(true);
    expect(endUserAllowed(path), path).toBe(true);
  });

  it("keeps phone administration and Project storage behind their owner/admin and Project checks", () => {
    for (const path of [
      "/v1/spaces/space-1/apps/inventory/api/phone-dashboard",
      "/v1/spaces/space-1/apps/inventory/api/phone-simulate",
      "/v1/spaces/space-1/projects/project-1/apps/inventory/api/storage",
    ]) expect(endUserAllowed(path), path).toBe(false);

    const gadget = read("workers/spaces/src/routes/gadget-mcp.ts");
    expect(gadget).toContain('"SELECT 1 FROM space_members WHERE space_id = ? AND tenant_id = ? AND end_user_id = ? AND suspended_at IS NULL"');
    expect(gadget).toContain('if (c.req.method === "PATCH" && role !== "owner" && role !== "admin")');
    expect(gadget).toContain('if (!readOnlyTool) return c.json({ error_code: "gadget_write_forbidden" }, 403)');
    expect(gadget).toContain('app.get("/spaces/:spaceId/projects/:projectId/apps/:appId/api/storage"');
    expect(gadget).toContain('if (role !== "owner" && role !== "admin") return c.json({ error_code: "forbidden" }, 403)');
  });
});

describe("every literal /v1 path in the shell resolves to a router route", () => {
  const literals = sourceFiles("apps/shell/src").flatMap((file) => {
    const src = read(file);
    return [...src.matchAll(/([`'"])(\/v1\/[^`'"\n]*)\1/g)].map((m) => ({
      file,
      line: src.slice(0, m.index).split("\n").length,
      path: concretePath((m[2] as string).replace(/\$\{[^}]*$/, "")),
    }));
  });

  it("scanner finds the shell call sites", () => {
    expect(literals.length).toBeGreaterThan(20);
  });

  it("each is served by some router route (method-agnostic)", () => {
    const unresolved = literals.filter((l) => !routerServesAnyMethod(l.path)).map((l) => `${l.file}:${l.line} ${l.path}`);
    expect(unresolved).toEqual([]);
  });

  // Ratchet (finding, needs triage): shell calls sent with a product `nps_` session whose path is NOT
  // in PRODUCT_END_USER_PATH_PATTERNS fall through to jwtAuth and fail "Malformed JWT" (the D-013
  // class; the same class was fixed for assistant panels, see tests/unit/router-assistant-panel-allowlist).
  // Some may be intentionally owner/JWT-only or reached through the desk cookie; the count may only
  // go DOWN. Lower BASELINE when an allowlist entry is added; a new unlisted shell path fails here.
  it("count of shell paths not on the end-user allowlist does not grow (ratchet)", () => {
    const preAuth = [/^\/v1\/spaces\/[^/]+\/end-users\//, /^\/v1\/products\/by-slug\//, /^\/v1\/auth\//];
    const BASELINE = 136;
    const offenders = literals
      .filter((l) => !preAuth.some((p) => p.test(l.path)) && !endUserAllowed(l.path))
      .map((l) => `${l.file}:${l.line} ${l.path}`);
    expect(offenders.length, offenders.join("\n")).toBeLessThanOrEqual(BASELINE);
  });

  it("concrete (non-wildcard) route table is non-empty", () => {
    expect(routerConcreteServes("/v1/models/catalog")).toBe(true);
  });
});
