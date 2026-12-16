import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker, { type ArtifactEnv } from "./index.js";
import { createRepositoryToken, verifyRepositoryToken } from "./repository-token.js";

// Covers the eight non-QA public routes of the artifact worker (spec D15-06). The QA seed and
// unseed routes have their own suite in qa-artifacts-route.test.ts.
//
//  1 POST   /spaces/:spaceId/artifacts
//  2 GET    /spaces/:spaceId/artifacts
//  3 GET    /spaces/:spaceId/artifacts/:artifactId
//  4 DELETE /spaces/:spaceId/artifacts/:artifactId
//  5 POST   /spaces/:spaceId/projects/:projectId/repository/mount-token
//  6 ALL    /spaces/:spaceId/projects/:projectId/repository/:operation
//  7 GET    /repos/:id/tree
//  8 GET    /repos/:id/objects/:oid

const secret = "artifact-routes-secret";
const TENANT_A = "tenant-1";
const SPACE_A = "space-1";
const TENANT_B = "tenant-2";
const SPACE_B = "space-2";

function harness() {
  const db = createFakeD1([
    "CREATE TABLE spaces(id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL)",
    `INSERT INTO spaces VALUES('${SPACE_A}','${TENANT_A}','active')`,
    `INSERT INTO spaces VALUES('${SPACE_B}','${TENANT_B}','active')`,
  ]);
  const objects = new Map<string, { bytes: Uint8Array; contentType: string; customMetadata: Record<string, string> }>();
  const bucket = {
    async put(key: string, value: Uint8Array, options: { customMetadata: Record<string, string>; httpMetadata: { contentType: string } }) {
      objects.set(key, { bytes: new Uint8Array(value), contentType: options.httpMetadata.contentType, customMetadata: options.customMetadata });
    },
    async get(key: string) {
      const row = objects.get(key);
      if (!row) return null;
      return { body: new Response(row.bytes).body, customMetadata: row.customMetadata, httpMetadata: { contentType: row.contentType }, size: row.bytes.byteLength };
    },
    async list({ prefix }: { prefix: string }) {
      const selected = [...objects].filter(([key]) => key.startsWith(prefix));
      return {
        objects: selected.map(([key, row]) => ({ key, size: row.bytes.byteLength, uploaded: new Date("2026-01-01T00:00:00.000Z"), customMetadata: row.customMetadata, httpMetadata: {} })),
        truncated: false,
      };
    },
    async delete(key: string) { objects.delete(key); },
  };
  const doFetch = vi.fn(async (request: Request) => Response.json({
    routed: new URL(request.url).pathname,
    scope: JSON.parse(request.headers.get("x-repository-scope") ?? "null"),
  }));
  const idFromName = vi.fn((name: string) => name);
  const env = {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: secret,
    PLATFORM_DB: db,
    ARTIFACT_BUCKET: bucket,
    REPOSITORY_DO: { idFromName, get: vi.fn((_id: string) => ({ fetch: doFetch })) },
  } as unknown as ArtifactEnv;
  const call = (request: Request) => worker.fetch(request, env, {} as ExecutionContext);
  const internal = async (tenantId: string, headers: Record<string, string> = {}) => ({
    "x-naelao-tenant-id": tenantId,
    "x-naelao-internal-token": await mintInternalToken(secret, tenantId),
    ...headers,
  });
  return { objects, doFetch, idFromName, call, internal };
}

const artifactPath = (spaceId: string, artifactId?: string) =>
  `https://artifact.test/spaces/${spaceId}/artifacts${artifactId ? `/${artifactId}` : ""}`;

describe("artifact worker routes", () => {
  it("1 POST /spaces/:spaceId/artifacts stores a text artifact and returns 201 with its metadata", async () => {
    const h = harness();
    const response = await h.call(new Request(artifactPath(SPACE_A), {
      method: "POST",
      headers: await h.internal(TENANT_A, { "content-type": "application/json" }),
      body: JSON.stringify({ filename: "notes.md", content: "# Notes" }),
    }));
    expect(response.status).toBe(201);
    const body = await response.json() as { artifact_id: string; filename: string; content_type: string; size: number };
    expect(body).toEqual({
      artifact_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      filename: "notes.md",
      content_type: "text/markdown; charset=utf-8",
      size: 7,
    });
    expect([...h.objects.keys()]).toEqual([`${TENANT_A}/${SPACE_A}/${body.artifact_id}/notes.md`]);
  });

  it("2 GET /spaces/:spaceId/artifacts lists only this tenant and space with the documented shape", async () => {
    const h = harness();
    const created = await h.call(new Request(artifactPath(SPACE_A), {
      method: "POST",
      headers: await h.internal(TENANT_A, { "content-type": "application/json" }),
      body: JSON.stringify({ filename: "a.txt", content: "A" }),
    }));
    const { artifact_id } = await created.json() as { artifact_id: string };
    const response = await h.call(new Request(artifactPath(SPACE_A), { headers: await h.internal(TENANT_A) }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ artifact_id, filename: "a.txt", content_type: "text/plain; charset=utf-8", size: 1, uploaded: "2026-01-01T00:00:00.000Z" }],
      count: 1,
      has_more: false,
    });
  });

  it("3 GET /spaces/:spaceId/artifacts/:artifactId returns the bytes with isolating headers", async () => {
    const h = harness();
    const created = await h.call(new Request(artifactPath(SPACE_A), {
      method: "POST",
      headers: await h.internal(TENANT_A, { "content-type": "application/json" }),
      body: JSON.stringify({ filename: "page.html", content: "<p>hi</p>" }),
    }));
    const { artifact_id } = await created.json() as { artifact_id: string };
    const response = await h.call(new Request(artifactPath(SPACE_A, artifact_id), { headers: await h.internal(TENANT_A) }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<p>hi</p>");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-artifact-id")).toBe(artifact_id);
  });

  it("4 DELETE /spaces/:spaceId/artifacts/:artifactId deletes the object and a repeat returns 404", async () => {
    const h = harness();
    const created = await h.call(new Request(artifactPath(SPACE_A), {
      method: "POST",
      headers: await h.internal(TENANT_A, { "content-type": "application/json" }),
      body: JSON.stringify({ filename: "gone.txt", content: "bye" }),
    }));
    const { artifact_id } = await created.json() as { artifact_id: string };
    const deleted = await h.call(new Request(artifactPath(SPACE_A, artifact_id), { method: "DELETE", headers: await h.internal(TENANT_A) }));
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true, count: 1 });
    expect(h.objects.size).toBe(0);
    const again = await h.call(new Request(artifactPath(SPACE_A, artifact_id), { method: "DELETE", headers: await h.internal(TENANT_A) }));
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ error_code: "not_found" });
  });

  it("5 POST mount-token returns a 5-minute repository token scoped to the tenant, space and project", async () => {
    const h = harness();
    const before = Date.now();
    const response = await h.call(new Request(`https://artifact.test/spaces/${SPACE_A}/projects/project-1/repository/mount-token`, {
      method: "POST",
      headers: await h.internal(TENANT_A),
    }));
    expect(response.status).toBe(200);
    const body = await response.json() as { token: string; expires_at: string; repository_url: string };
    expect(body.repository_url).toBe("https://artifact.test/repos/project-1");
    const expiresAt = Date.parse(body.expires_at);
    expect(expiresAt - before).toBeGreaterThan(4 * 60_000);
    expect(expiresAt - before).toBeLessThanOrEqual(5 * 60_000 + 1000);
    const claims = await verifyRepositoryToken(secret, body.token, "project-1");
    expect(claims).toEqual({ tenantId: TENANT_A, spaceId: SPACE_A, projectId: "project-1", repoId: "project-1", exp: expiresAt });
  });

  it("6 ALL repository/:operation forwards to the DO named by the authenticated scope only", async () => {
    const h = harness();
    const response = await h.call(new Request(`https://artifact.test/spaces/${SPACE_A}/projects/project-1/repository/refs?x=1`, {
      headers: await h.internal(TENANT_A),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      routed: "/refs",
      scope: { tenantId: TENANT_A, spaceId: SPACE_A, projectId: "project-1" },
    });
    expect(h.idFromName).toHaveBeenCalledWith(`${TENANT_A}:${SPACE_A}:project-1`);
  });

  it("7 GET /repos/:id/tree accepts a token for that project and rejects a token for another project with 401", async () => {
    const h = harness();
    const token = await createRepositoryToken(secret, { tenantId: TENANT_A, spaceId: SPACE_A, projectId: "project-1", repoId: "project-1", exp: Date.now() + 60_000 });
    const ok = await h.call(new Request("https://artifact.test/repos/project-1/tree", { headers: { authorization: `Bearer ${token}` } }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ routed: "/tree", scope: { tenantId: TENANT_A, spaceId: SPACE_A, projectId: "project-1", repoId: "project-1", exp: expect.any(Number) } });

    const wrongProject = await h.call(new Request("https://artifact.test/repos/project-2/tree", { headers: { authorization: `Bearer ${token}` } }));
    expect(wrongProject.status).toBe(401);
    expect(await wrongProject.json()).toEqual({ error: "invalid_repository_token" });
  });

  it("8 GET /repos/:id/objects/:oid forwards the immutable object id and rejects an expired token with 401", async () => {
    const h = harness();
    const oid = "a".repeat(40);
    const token = await createRepositoryToken(secret, { tenantId: TENANT_A, spaceId: SPACE_A, projectId: "project-1", repoId: "project-1", exp: Date.now() + 60_000 });
    const ok = await h.call(new Request(`https://artifact.test/repos/project-1/objects/${oid}`, { headers: { authorization: `Bearer ${token}` } }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ routed: `/object/${oid}` });

    const expired = await createRepositoryToken(secret, { tenantId: TENANT_A, spaceId: SPACE_A, projectId: "project-1", repoId: "project-1", exp: Date.now() - 1 });
    const stale = await h.call(new Request(`https://artifact.test/repos/project-1/objects/${oid}`, { headers: { authorization: `Bearer ${expired}` } }));
    expect(stale.status).toBe(401);
    expect(await stale.json()).toEqual({ error: "invalid_repository_token" });
  });

  describe("space to tenant verification (D15-06 T0: tenant A token with tenant B space gives 404)", () => {
    it("artifact create, list, read and delete under a foreign space return 404 and touch nothing", async () => {
      const h = harness();
      const create = await h.call(new Request(artifactPath(SPACE_B), {
        method: "POST",
        headers: await h.internal(TENANT_A, { "content-type": "application/json" }),
        body: JSON.stringify({ filename: "x.txt", content: "x" }),
      }));
      const list = await h.call(new Request(artifactPath(SPACE_B), { headers: await h.internal(TENANT_A) }));
      const read = await h.call(new Request(artifactPath(SPACE_B, "artifact-1"), { headers: await h.internal(TENANT_A) }));
      const remove = await h.call(new Request(artifactPath(SPACE_B, "artifact-1"), { method: "DELETE", headers: await h.internal(TENANT_A) }));
      expect([create.status, list.status, read.status, remove.status]).toEqual([404, 404, 404, 404]);
      expect(h.objects.size).toBe(0);
    });

    it("mount-token and repository operations under a foreign space return 404 and never reach the DO", async () => {
      const h = harness();
      const mount = await h.call(new Request(`https://artifact.test/spaces/${SPACE_B}/projects/project-1/repository/mount-token`, {
        method: "POST",
        headers: await h.internal(TENANT_A),
      }));
      const operation = await h.call(new Request(`https://artifact.test/spaces/${SPACE_B}/projects/project-1/repository/refs`, {
        headers: await h.internal(TENANT_A),
      }));
      expect([mount.status, operation.status]).toEqual([404, 404]);
      expect(h.doFetch).not.toHaveBeenCalled();
    });

    it("a valid token for the caller's own tenant and space still works", async () => {
      const h = harness();
      const response = await h.call(new Request(artifactPath(SPACE_A), { headers: await h.internal(TENANT_A) }));
      expect(response.status).toBe(200);
    });
  });

  it("rejects an artifact request without an internal token with 403 before any handler runs", async () => {
    const h = harness();
    const response = await h.call(new Request(artifactPath(SPACE_A), { headers: { "x-naelao-tenant-id": TENANT_A } }));
    expect(response.status).toBe(403);
    expect(h.objects.size).toBe(0);
  });
});
