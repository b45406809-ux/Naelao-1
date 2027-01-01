// G-A01: Artifact worker — agent-authored deliverable storage in R2.
//
// Phase 5: this worker existed but was never actually wired into anything — no router route,
// no service binding from any caller, and its own routes/auth were built for a shape that could
// never have worked once wired: routes were registered under /v1/artifacts with spaceId read from
// an `x-naelao-space-id` HEADER (proxyTo strips /v1 before forwarding, and the router only ever
// resets/verifies tenant-id/user-id/role headers — a raw space-id header would have been fully
// caller-spoofable), and there was NO auth gate of any kind, trusting every identity header as-is.
// Rebuilt to match this codebase's real convention: spaceId in the URL PATH (like every other
// worker's /spaces/:spaceId/... routes), requireInternalHmac gating every route (this worker is
// workers_dev=false and reached only via a direct service binding or the router's proxyTo, never
// directly), and a real LIST route (there wasn't one — a per-space artifact browser needs it).
import {
  badRequest,
  errorResponse,
  notFound,
  requestId,
  readBoundedRequestBytes,
  readBoundedRequestText,
  requireInternalHmac,
  verifyQaSeedRequest,
  isQaLabTenant, storageAllowsUpload, STORAGE_FULL_MESSAGE } from "@naelao/http";
import { Hono, type Context } from "hono";
import { applyDurableObjectJurisdiction } from "@naelao/security";
import { inferWorkspaceContentType, resolveFileContentType } from "@naelao/types";
export { RepositoryDO } from "./RepositoryDO.js";
import { repositoryName, assertSegment } from "./repository.js";
import {
  createRepositoryToken,
  verifyRepositoryToken,
} from "./repository-token.js";
import { traced, traceHandlers } from "../../../packages/tracing/src/index.js";

// ── Env ───────────────────────────────────────────────────────────────────────

export interface ArtifactEnv {
  ENVIRONMENT: string;
  QA_SEED_ENABLED?: string;
  QA_SEED_SECRET?: string;
  DATA_JURISDICTION?: "eu";
  PLATFORM_SECRET: string;
  BILLING_WORKER?: Fetcher;
  PLATFORM_DB: D1Database;
  ARTIFACT_BUCKET: R2Bucket;
  REPOSITORY_OBJECTS: R2Bucket;
  REPOSITORY_DO: DurableObjectNamespace;
}

function validateEnv(env: ArtifactEnv): void {
  if (!env.PLATFORM_SECRET)
    throw new Error("Missing required secret: PLATFORM_SECRET");
  applyDurableObjectJurisdiction(env as unknown as Record<string, unknown>, env.DATA_JURISDICTION, ["REPOSITORY_DO"]);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// Keyed {tenantId}/{spaceId}/{artifactId}/{filename} — one artifact is exactly one R2 object (no
// chunking, unlike KB documents), so a list-by-prefix at the artifact-id level always returns
// either zero or one real object.
function buildR2Key(
  tenantId: string,
  spaceId: string,
  artifactId: string,
  filename: string
): string {
  return `${tenantId}/${spaceId}/${artifactId}/${filename}`;
}
function buildR2Prefix(
  tenantId: string,
  spaceId: string,
  artifactId?: string
): string {
  return artifactId
    ? `${tenantId}/${spaceId}/${artifactId}/`
    : `${tenantId}/${spaceId}/`;
}

const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;
const MAX_ARTIFACT_REQUEST_BYTES = 7 * 1024 * 1024;
const QA_ARTIFACT_ROW = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const QA_ARTIFACT_BATCH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function requireTenant(c: {
  req: { header: (h: string) => string | undefined };
}): string {
  const tenantId = c.req.header("x-naelao-tenant-id");
  if (!tenantId) throw badRequest("x-naelao-tenant-id header is required");
  return tenantId;
}

async function writeArtifactObject(env: ArtifactEnv, tenantId: string, spaceId: string, artifactId: string,
  filename: string, mimeType: string, bytes: Uint8Array, customMetadata: Record<string, string> = {}): Promise<void> {
  const r2Key = buildR2Key(tenantId, spaceId, artifactId, filename);
  await env.ARTIFACT_BUCKET.put(r2Key, bytes, { httpMetadata: { contentType: mimeType },
    customMetadata: { tenantId, spaceId, filename, content_type: mimeType, ...customMetadata } });
}

async function qaArtifactScope(c: Context<{ Bindings: ArtifactEnv }>, spaceId: string) {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!await verifyQaSeedRequest(c.req.raw, tenantId, { environment: c.env.ENVIRONMENT, enabled: c.env.QA_SEED_ENABLED,
    secret: c.env.QA_SEED_SECRET, platformSecret: c.env.PLATFORM_SECRET }) || !await isQaLabTenant(c.env.PLATFORM_DB, tenantId)) return null;
  const space = await c.env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id=? AND tenant_id=? AND status='active'")
    .bind(spaceId, tenantId).first();
  return space ? { tenantId } : null;
}

// ── Hono app ──────────────────────────────────────────────────────────────────

const app = new Hono<{ Bindings: ArtifactEnv }>();

app.use("*", requestId);
app.use("*", async (c, next) => {
  validateEnv(c.env);
  await next();
});

app.use(
  "/spaces/:spaceId/artifacts",
  requireInternalHmac(
    (c) => (c as unknown as { env: ArtifactEnv }).env.PLATFORM_SECRET
  )
);
app.use(
  "/spaces/:spaceId/artifacts/*",
  requireInternalHmac(
    (c) => (c as unknown as { env: ArtifactEnv }).env.PLATFORM_SECRET
  )
);
// D15-06: the HMAC token proves the tenant, not that the path's space belongs to it. Every
// space-scoped route verifies space↔tenant against the platform database before touching storage.
// A foreign or unknown space is reported as not found, never as forbidden, so it is not enumerable.
async function requireSpaceOwnedByTenant(
  c: Context<{ Bindings: ArtifactEnv }>,
  next: () => Promise<void>
): Promise<void> {
  const tenantId = requireTenant(c);
  const spaceId = c.req.param("spaceId") ?? "";
  const space = await c.env.PLATFORM_DB.prepare("SELECT id FROM spaces WHERE id=? AND tenant_id=?")
    .bind(spaceId, tenantId).first();
  if (!space) throw notFound("Space");
  await next();
}
app.use("/spaces/:spaceId/artifacts", requireSpaceOwnedByTenant);
app.use("/spaces/:spaceId/artifacts/*", requireSpaceOwnedByTenant);

// Repository operations are routed to exactly one Durable Object per tenant/space/project. The
// caller cannot select a DO id or R2 prefix directly; both are derived from authenticated scope.
// The workspace `reconcile` operation uses that same DO to replay canonical R2 files into the
// branch's Git projection after an interrupted workspace-to-commit handoff.
app.use(
  "/spaces/:spaceId/projects/:projectId/repository/*",
  requireInternalHmac(
    (c) => (c as unknown as { env: ArtifactEnv }).env.PLATFORM_SECRET
  )
);
app.use("/spaces/:spaceId/projects/:projectId/repository/*", requireSpaceOwnedByTenant);
app.post(
  "/spaces/:spaceId/projects/:projectId/repository/mount-token",
  async (c) => {
    const scope = {
      tenantId: assertSegment(requireTenant(c), "tenant"),
      spaceId: assertSegment(c.req.param("spaceId"), "space"),
      projectId: assertSegment(c.req.param("projectId"), "project"),
    };
    const expiresAt = Date.now() + 5 * 60_000;
    const token = await createRepositoryToken(c.env.PLATFORM_SECRET, {
      ...scope,
      repoId: scope.projectId,
      exp: expiresAt,
    });
    const origin = new URL(c.req.url).origin;
    return c.json({
      token,
      expires_at: new Date(expiresAt).toISOString(),
      repository_url: `${origin}/repos/${scope.projectId}`,
    });
  }
);
app.all(
  "/spaces/:spaceId/projects/:projectId/repository/:operation",
  async (c) => {
    const scope = {
      tenantId: assertSegment(requireTenant(c), "tenant"),
      spaceId: assertSegment(c.req.param("spaceId"), "space"),
      projectId: assertSegment(c.req.param("projectId"), "project"),
    };
    const stub = c.env.REPOSITORY_DO.get(
      c.env.REPOSITORY_DO.idFromName(repositoryName(scope))
    );
    const source = new URL(c.req.url);
    const target = new URL(
      `https://repository.internal/${c.req.param("operation")}`
    );
    target.search = source.search;
    const headers = new Headers(c.req.raw.headers);
    headers.set("x-repository-scope", JSON.stringify(scope));
    return traced(stub).fetch(
      new Request(target, {
        method: c.req.method,
        headers,
        body: c.req.raw.body,
      })
    );
  }
);

async function mountedRepository(c: Context<{ Bindings: ArtifactEnv }>) {
  const repoId = assertSegment(c.req.param("id"), "repository");
  const authorization = c.req.header("authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  const claims = token
    ? await verifyRepositoryToken(c.env.PLATFORM_SECRET, token, repoId)
    : null;
  if (!claims) return null;
  const stub = c.env.REPOSITORY_DO.get(
    c.env.REPOSITORY_DO.idFromName(repositoryName(claims))
  );
  return { stub, claims };
}

// Narrow capability routes consumed by container mounts. Tree responses contain metadata only;
// blobs are fetched separately by immutable object id on the first filesystem read.
app.get("/repos/:id/tree", async (c) => {
  const mounted = await mountedRepository(c);
  if (!mounted) return c.json({ error: "invalid_repository_token" }, 401);
  const source = new URL(c.req.url);
  const target = new URL("https://repository.internal/tree");
  target.search = source.search;
  const headers = new Headers({
    "x-repository-scope": JSON.stringify(mounted.claims),
  });
  return traced(mounted.stub).fetch(new Request(target, { headers }));
});

app.get("/repos/:id/objects/:oid", async (c) => {
  const mounted = await mountedRepository(c);
  if (!mounted) return c.json({ error: "invalid_repository_token" }, 401);
  const source = new URL(c.req.url);
  const target = new URL(
    `https://repository.internal/object/${c.req.param("oid")}`
  );
  target.search = source.search;
  const headers = new Headers({
    "x-repository-scope": JSON.stringify(mounted.claims),
  });
  return traced(mounted.stub).fetch(new Request(target, { headers }));
});

// POST /spaces/:spaceId/artifacts — create an artifact. Accepts multipart/form-data (a 'file'
// field) OR a JSON body — either {filename, content, content_type?} for plain text (the common
// agent-authored case: HTML/markdown/code) or {filename, content_type, data_base64} for binary.
app.post("/spaces/:spaceId/artifacts", async (c) => {
  const tenantId = requireTenant(c);
  const spaceId = c.req.param("spaceId");
  const artifactId = crypto.randomUUID();
  const contentType = c.req.header("content-type") ?? "";

  let fileBytes: Uint8Array;
  let filename: string;
  let mimeType: string;

  let requestBytes: Uint8Array;
  try { requestBytes = await readBoundedRequestBytes(c.req.raw, MAX_ARTIFACT_REQUEST_BYTES); }
  catch { return c.json({ error_code: "artifact_request_too_large" }, 413); }

  if (contentType.includes("multipart/form-data")) {
    const headers = new Headers(c.req.raw.headers);
    headers.delete("content-length");
    const formData = await new Request(c.req.url, { method: "POST", headers, body: requestBytes }).formData();
    const fileField = formData.get("file");
    if (!fileField || typeof fileField === "string") {
      throw badRequest("multipart body must contain a 'file' field");
    }
    const fileBlob = fileField as unknown as Blob & {
      name: string;
      type: string;
    };
    filename = fileBlob.name || `artifact-${artifactId}`;
    mimeType = resolveFileContentType(filename, fileBlob.type);
    fileBytes = new Uint8Array(await fileBlob.arrayBuffer());
  } else {
    let body: {
      content_type?: string;
      content?: string;
      data_base64?: string;
      filename?: string;
    };
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(requestBytes));
    } catch {
      throw badRequest("Invalid JSON body or unsupported content type");
    }
    if (!body.filename) throw badRequest("filename is required");
    filename = body.filename;
    mimeType = resolveFileContentType(filename, body.content_type);
    if (typeof body.content === "string") {
      if (mimeType === "application/octet-stream") mimeType = "text/plain; charset=utf-8";
      fileBytes = new TextEncoder().encode(body.content);
    } else if (body.data_base64) {
      const binaryStr = atob(body.data_base64);
      fileBytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        fileBytes[i] = binaryStr.charCodeAt(i);
      }
    } else {
      throw badRequest("content or data_base64 is required");
    }
  }

  if (fileBytes.byteLength > MAX_ARTIFACT_BYTES) {
    throw badRequest(`Artifact exceeds the maximum size of 5MB`);
  }

  if (!await storageAllowsUpload(c.env.BILLING_WORKER ? traced(c.env.BILLING_WORKER) : undefined, c.env.PLATFORM_SECRET, tenantId, spaceId))
    return c.json({ error_code: "storage_limit_reached", message: STORAGE_FULL_MESSAGE }, 402);
  await writeArtifactObject(c.env, tenantId, spaceId, artifactId, filename, mimeType, fileBytes);

  return c.json(
    {
      artifact_id: artifactId,
      filename,
      content_type: mimeType,
      size: fileBytes.byteLength,
    },
    201
  );
});

// GET /spaces/:spaceId/artifacts — list every artifact in this space.
app.get("/spaces/:spaceId/artifacts", async (c) => {
  const tenantId = requireTenant(c);
  const spaceId = c.req.param("spaceId");
  const prefix = buildR2Prefix(tenantId, spaceId);
  const rawLimit = c.req.query("limit");
  const parsedLimit = rawLimit === undefined ? 100 : Number(rawLimit);
  if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) throw badRequest("limit must be an integer from 1 to 200");
  const limit = parsedLimit;
  const cursor = c.req.query("cursor");
  if (cursor !== undefined && (!cursor || cursor.length > 2048)) throw badRequest("cursor must contain at most 2048 characters");
  const items: Array<{
    artifact_id: string;
    filename: string;
    content_type: string;
    size: number;
    uploaded: string;
  }> = [];
  const listed = await c.env.ARTIFACT_BUCKET.list({ prefix, limit, ...(cursor ? { cursor } : {}) });
  for (const o of listed.objects) {
    const rest = o.key.slice(prefix.length); // {artifactId}/{filename}
    const slash = rest.indexOf("/");
    const artifactId = slash === -1 ? rest : rest.slice(0, slash);
    const filename = slash === -1 ? "" : rest.slice(slash + 1);
    items.push({
      artifact_id: artifactId,
      filename,
      content_type:
        o.customMetadata?.["content_type"] ??
        o.httpMetadata?.contentType ??
        inferWorkspaceContentType(filename),
      size: o.size,
      uploaded: o.uploaded.toISOString(),
    });
  }
  if (listed.truncated && !listed.cursor) return c.json({ error_code: "artifact_pagination_unavailable" }, 503);
  return c.json({ data: items, count: items.length, has_more: listed.truncated, ...(listed.truncated ? { next_cursor: listed.cursor } : {}) });
});

// GET /spaces/:spaceId/artifacts/:artifactId — download/preview one artifact.
app.get("/spaces/:spaceId/artifacts/:artifactId", async (c) => {
  const tenantId = requireTenant(c);
  const spaceId = c.req.param("spaceId");
  const artifactId = c.req.param("artifactId");

  const prefix = buildR2Prefix(tenantId, spaceId, artifactId);
  const listed = await c.env.ARTIFACT_BUCKET.list({ prefix });
  const firstObject = listed.objects[0];
  if (!firstObject) throw notFound("Artifact");

  const object = await c.env.ARTIFACT_BUCKET.get(firstObject.key);
  if (!object) throw notFound("Artifact");

  const mimeType =
    object.customMetadata?.["content_type"] ??
    object.httpMetadata?.contentType ??
    inferWorkspaceContentType(firstObject.key.slice(prefix.length));
  const filename = firstObject.key.slice(prefix.length);
  const encodedFilename = encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

  return new Response(object.body, {
    headers: {
      "Content-Type": mimeType,
      "Content-Disposition": `attachment; filename="artifact"; filename*=UTF-8''${encodedFilename}`,
      "Content-Security-Policy": "sandbox; default-src 'none'; object-src 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "X-Artifact-Id": artifactId,
      // Headers are byte strings; RFC3986 encoding preserves arbitrary Unicode names without
      // turning control characters into a header-injection vector.
      "X-Artifact-Filename": encodedFilename,
    },
  });
});

// DELETE /spaces/:spaceId/artifacts/:artifactId — delete an artifact.
app.delete("/spaces/:spaceId/artifacts/:artifactId", async (c) => {
  const tenantId = requireTenant(c);
  const spaceId = c.req.param("spaceId");
  const artifactId = c.req.param("artifactId");

  const prefix = buildR2Prefix(tenantId, spaceId, artifactId);
  const listed = await c.env.ARTIFACT_BUCKET.list({ prefix });
  if (listed.objects.length === 0) throw notFound("Artifact");

  const deleteKeys = listed.objects.map((obj) => obj.key);
  await Promise.all(deleteKeys.map((key) => c.env.ARTIFACT_BUCKET.delete(key)));

  return c.json({ deleted: true, count: deleteKeys.length });
});

app.post("/internal/qa/seed/artifacts", async c => {
  let body: { space_id?: unknown; seed_batch_id?: unknown; rows?: unknown };
  try { body = JSON.parse(await readBoundedRequestText(c.req.raw, 20 * 1024 * 1024)) as typeof body; }
  catch { return c.json({ error_code: "invalid_qa_seed_batch" }, 400); }
  if (typeof body.space_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.space_id)
    || typeof body.seed_batch_id !== "string" || !QA_ARTIFACT_BATCH.test(body.seed_batch_id)
    || !Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 500) return c.json({ error_code: "invalid_qa_seed_batch" }, 400);
  const scope = await qaArtifactScope(c, body.space_id);
  if (!scope) return c.json({ error_code: "not_found" }, 404);
  const rows = body.rows as Array<Record<string, unknown>>;
  const seenIds = new Set<string>(), seenNames = new Set<string>();
  let totalBytes = 0;
  for (const row of rows) {
    if (!row || typeof row.row_id !== "string" || !QA_ARTIFACT_ROW.test(row.row_id) || seenIds.has(row.row_id)
      || typeof row.filename !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(row.filename) || row.filename.includes("..") || seenNames.has(row.filename)
      || typeof row.content !== "string") return c.json({ error_code: "invalid_qa_seed_row" }, 400);
    const bytes = new TextEncoder().encode(row.content);
    if (bytes.byteLength > MAX_ARTIFACT_BYTES) return c.json({ error_code: "artifact_too_large" }, 413);
    totalBytes += bytes.byteLength;
    if (totalBytes > 20 * 1024 * 1024) return c.json({ error_code: "qa_seed_batch_too_large" }, 413);
    seenIds.add(row.row_id); seenNames.add(row.filename);
  }
  let inserted = 0, reconciled = 0;
  for (const row of rows) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${scope.tenantId}:${body.space_id}:${body.seed_batch_id}:${row.row_id}`));
    const artifactId = `qa-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
    const filename = row.filename as string, bytes = new TextEncoder().encode(row.content as string);
    const mimeType = resolveFileContentType(filename, typeof row.content_type === "string" ? row.content_type : "text/plain; charset=utf-8");
    const key = buildR2Key(scope.tenantId, body.space_id, artifactId, filename);
    const existing = await c.env.ARTIFACT_BUCKET.get(key);
    if (existing) {
      const metadata = existing.customMetadata ?? {};
      const priorBytes = new Uint8Array(await existing.arrayBuffer());
      const sameBytes = priorBytes.length === bytes.length && priorBytes.every((byte, index) => byte === bytes[index]);
      if (metadata["qa_seed_batch_id"] !== body.seed_batch_id || metadata["qa_seed_row_id"] !== row.row_id
        || metadata["tenantId"] !== scope.tenantId || metadata["spaceId"] !== body.space_id
        || metadata["filename"] !== filename || metadata["content_type"] !== mimeType || !sameBytes)
        return c.json({ error_code: "qa_seed_artifact_conflict" }, 409);
      reconciled += 1;
      continue;
    }
    await writeArtifactObject(c.env, scope.tenantId, body.space_id, artifactId, filename, mimeType, bytes,
      { qa_seed_batch_id: body.seed_batch_id as string, qa_seed_row_id: row.row_id as string });
    inserted += 1;
  }
  return c.json({ seed_batch_id: body.seed_batch_id, inserted, reconciled });
});

app.post("/internal/qa/unseed/artifacts", async c => {
  let body: { space_id?: unknown; seed_batch_id?: unknown };
  try { body = JSON.parse(await readBoundedRequestText(c.req.raw, 16 * 1024)) as typeof body; }
  catch { return c.json({ error_code: "invalid_qa_seed_batch" }, 400); }
  if (typeof body.space_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(body.space_id)
    || typeof body.seed_batch_id !== "string" || !QA_ARTIFACT_BATCH.test(body.seed_batch_id)) return c.json({ error_code: "invalid_qa_seed_batch" }, 400);
  const scope = await qaArtifactScope(c, body.space_id);
  if (!scope) return c.json({ error_code: "not_found" }, 404);
  const prefix = buildR2Prefix(scope.tenantId, body.space_id);
  let cursor: string | undefined, deleted = 0;
  do {
    const listOptions = { prefix, limit: 1000, include: ["customMetadata" as const], ...(cursor ? { cursor } : {}) };
    const result = await c.env.ARTIFACT_BUCKET.list(listOptions as Parameters<R2Bucket["list"]>[0]);
    const keys = result.objects.filter(object => object.customMetadata?.["qa_seed_batch_id"] === body.seed_batch_id
      && object.customMetadata?.["tenantId"] === scope.tenantId && object.customMetadata?.["spaceId"] === body.space_id).map(object => object.key);
    if (keys.length) { await Promise.all(keys.map(key => c.env.ARTIFACT_BUCKET.delete(key))); deleted += keys.length; }
    if (result.truncated && !result.cursor) return c.json({ error_code: "artifact_pagination_unavailable" }, 503);
    cursor = result.truncated ? result.cursor : undefined;
  } while (cursor);
  return c.json({ seed_batch_id: body.seed_batch_id, deleted });
});

// ── Error handler ─────────────────────────────────────────────────────────────
app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));

// ── Export ────────────────────────────────────────────────────────────────────
export default traceHandlers({
  fetch: app.fetch,
}) satisfies ExportedHandler<ArtifactEnv>;
