import {
  DOGFOOD_EXTENSION_BY_ID, decodeExtensionPublisherPublicKey, extensionPublisherKeyId, extensionPublisherSigningPayload, validateExtensionManifest,
  verifyExtensionPublisherRelease, type ExtensionManifest,
} from "@naelao/agent-sdk";
import { requireInternalHmac } from "@naelao/http";
import type { Context, Hono } from "hono";
import { registerPartnerAccountRoutes } from "./partner-accounts.js";
import { registerPartnerClientRoutes } from "./partner-clients.js";
import { partnerReleaseProblems } from "./partner-release-policy.js";
import { canEditPlanClasses } from "./routes/plan-classes.js";

/**
 * Cross-customer releases (master spec Part 33, P33.02). A partner submits a signed release from their Space, a
 * Naelao operator lists it, and another customer's admin copies it into their own Space, where the ordinary install
 * review and install run. Nothing flows back: the partner can read their own releases and their status, never who
 * installed them. Off unless PARTNER_RELEASES_ENABLED is "true".
 */
export interface PartnerReleaseEnv {
  PLATFORM_DB: D1Database;
  PLATFORM_SECRET: string;
  SCRIPTS_R2?: R2Bucket;
  PARTNER_RELEASES_ENABLED?: string;
  PLATFORM_OPERATOR_ORG_IDS?: string;
  NAELAO_DASHBOARD_TENANT_ID?: string;
}

/** A release the host has already verified in the partner's own Space. */
export interface VerifiedPartnerSource {
  manifest: ExtensionManifest; manifestJson: string; manifestSha256: string; artifactSha256: string; publisherId: string;
  publisherKeyId: string; publisherSignature: string; publisherPayloadSha256: string; artifactPaths: string[]; installable: boolean;
}

export interface PartnerReleaseHost<T extends PartnerReleaseEnv> {
  /** Resolves a Space the caller may administer, or null. */
  adminSpace(c: Context<{ Bindings: T }>, spaceId: string): Promise<{ tenantId: string } | null>;
  inspect(env: T, tenantId: string, spaceId: string, extensionId: string, version: string):
    Promise<{ ok: true; package: VerifiedPartnerSource } | { ok: false; error: string }>;
  /** Publisher key ids of every release of this extension the Space already holds. */
  existingKeyIds(env: T, tenantId: string, spaceId: string, extensionId: string): Promise<string[] | null>;
  persist(env: T, tenantId: string, spaceId: string, importedBy: string, pkg: VerifiedPartnerSource):
    Promise<{ ok: true; imported: boolean } | { ok: false; error: string }>;
  /** Puts a notice in a Space's inbox. */
  notify(env: T, space: { tenantId: string; spaceId: string }, notice: { title: string; body: string; related_id: string }): Promise<boolean>;
  reportWrite(env: T, write: { tenantId: string; spaceId: string; bundleId: string; version: string; path: string; bytes: number }): Promise<void>;
}

interface Row {
  id: string; publisher_tenant_id: string; publisher_space_id: string; extension_id: string; version: string;
  manifest_json: string; artifact_sha256: string; artifact_paths_json: string; publisher_id: string; publisher_key_id: string;
  public_key_b64url: string; publisher_signature: string; publisher_payload_sha256: string; status: string; created_at: string;
}

const callerId = (c: { req: { header(name: string): string | undefined } }) => c.req.header("x-naelao-user-id") ?? "";
const EXTENSION_ID = /^ext_[a-z0-9_-]{2,62}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PAGE_PATH = /^\.\/[A-Za-z0-9._-]{1,128}\.html$/;

async function sha256(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function readPages(bucket: R2Bucket, prefix: string, paths: string[]): Promise<Record<string, string> | null> {
  const pages: Record<string, string> = {};
  for (const path of paths) {
    if (!PAGE_PATH.test(path)) return null;
    const object = await bucket.get(`${prefix}/${path.slice(2)}`);
    if (!object || object.size < 1 || object.size > 512_000) return null;
    try { pages[path] = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await object.arrayBuffer()); }
    catch { return null; }
  }
  return pages;
}

/** Writes once; an existing object must already hold the same text. */
async function writeImmutable(bucket: R2Bucket, key: string, source: string): Promise<"written" | "present" | "conflict"> {
  const put = await bucket.put(key, source, { onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "text/html; charset=utf-8" },
    customMetadata: { sha256: await sha256(source), size: String(new TextEncoder().encode(source).byteLength) } });
  const stored = await bucket.get(key);
  if (!stored || new TextDecoder().decode(await stored.arrayBuffer()) !== source) return "conflict";
  return put ? "written" : "present";
}

export function registerPartnerReleaseRoutes<T extends PartnerReleaseEnv>(app: Hono<{ Bindings: T }>, host: PartnerReleaseHost<T>): void {
  const submissions = "/spaces/:spaceId/partner-releases";
  const catalog = "/spaces/:spaceId/partner-catalog";
  const install = "/spaces/:spaceId/partner-catalog/:releaseId/import";
  const review = "/platform/partner-releases";
  const account = "/spaces/:spaceId/partner-account";
  for (const path of [submissions, catalog, install, review, `${review}/:releaseId`, account, `${account}/leave`,
    "/platform/partners", "/platform/partners/:partnerSpaceId", "/spaces/:spaceId/partner-clients", "/spaces/:spaceId/partner-clients/:linkId",
    "/spaces/:spaceId/partner-clients/:linkId/limit",
    "/spaces/:spaceId/partner-links", "/spaces/:spaceId/partner-links/:linkId"]) {
    app.use(path, requireInternalHmac(c => (c as unknown as { env: T }).env.PLATFORM_SECRET ?? ""));
    app.use(path, async (c, next) => (c.env as T).PARTNER_RELEASES_ENABLED === "true" ? next() : c.json({ error_code: "not_found" }, 404));
  }
  // A platform operator, or an owner or admin of the Naelao team (who already run the team dashboard).
  const operator = (c: Context<{ Bindings: T }>) => {
    const tenant = c.req.header("x-naelao-tenant-id") ?? "", role = c.req.header("x-naelao-role") ?? "";
    return canEditPlanClasses(c.env, tenant, role)
      || (!!tenant && tenant === c.env.NAELAO_DASHBOARD_TENANT_ID && (role === "owner" || role === "admin"));
  };

  registerPartnerAccountRoutes<T>(app, { adminSpace: (c, spaceId) => host.adminSpace(c, spaceId), operator });
  registerPartnerClientRoutes<T>(app, { adminSpace: (c, spaceId) => host.adminSpace(c, spaceId) });

  app.post(submissions, async c => {
    const spaceId = c.req.param("spaceId")!;
    const space = await host.adminSpace(c, spaceId);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const approved = await c.env.PLATFORM_DB.prepare("SELECT 1 AS ok FROM partner_accounts WHERE space_id=? AND tenant_id=? AND status='approved'")
      .bind(spaceId, space.tenantId).first();
    if (!approved) return c.json({ error_code: "partner_not_approved" }, 403);
    const body = await c.req.json<{ extension_id?: unknown; version?: unknown; client_id?: unknown }>()
      .catch(() => ({} as { extension_id?: unknown; version?: unknown; client_id?: unknown }));
    const extensionId = typeof body.extension_id === "string" ? body.extension_id : "";
    const version = typeof body.version === "string" ? body.version : "";
    if (!EXTENSION_ID.test(extensionId) || !VERSION.test(version)) return c.json({ error_code: "partner_release_request_invalid" }, 400);
    // Naelao's own extension names are not a partner's to take.
    if (Object.hasOwn(DOGFOOD_EXTENSION_BY_ID, extensionId)) return c.json({ error_code: "partner_extension_id_taken" }, 409);
    const onlyClient = typeof body.client_id === "string" && body.client_id ? body.client_id : null;
    if (onlyClient && !await c.env.PLATFORM_DB.prepare(
      "SELECT 1 AS ok FROM partner_clients WHERE id=? AND partner_space_id=? AND partner_tenant_id=? AND status='linked'")
      .bind(onlyClient, spaceId, space.tenantId).first()) return c.json({ error_code: "partner_client_not_found" }, 404);
    // An extension id belongs to the first Space that submitted it, so nobody can publish "updates" to someone else's.
    const taken = await c.env.PLATFORM_DB.prepare(`SELECT 1 AS taken FROM partner_releases WHERE extension_id=?
      AND (publisher_tenant_id!=? OR publisher_space_id!=?) LIMIT 1`).bind(extensionId, space.tenantId, spaceId).first();
    if (taken) return c.json({ error_code: "partner_extension_id_taken" }, 409);
    const source = await host.inspect(c.env, space.tenantId, spaceId, extensionId, version);
    if (!source.ok) return c.json({ error_code: `partner_release_${source.error}` }, source.error === "release_not_found" ? 404 : 409);
    const pkg = source.package;
    // "pub_self" marks what a bot wrote inside one Space. Sharing it takes a publisher of its own (P33.02).
    if (pkg.publisherId === "pub_self") return c.json({ error_code: "partner_release_not_allowed", problems: ["made_in_one_space"] }, 422);
    if (!c.env.SCRIPTS_R2) return c.json({ error_code: "partner_release_storage_unavailable" }, 503);
    if (pkg.artifactPaths.some(path => !PAGE_PATH.test(path)))
      return c.json({ error_code: "partner_release_not_allowed", problems: partnerReleaseProblems(pkg.manifest,
        Object.fromEntries(pkg.artifactPaths.map(path => [path, ""]))) }, 422);
    const pages = await readPages(c.env.SCRIPTS_R2, `spaces/${spaceId}/extensions/${extensionId}/${version}`, pkg.artifactPaths);
    if (!pages) return c.json({ error_code: "partner_release_artifact_unavailable" }, 409);
    const problems = partnerReleaseProblems(pkg.manifest, pages);
    if (!pkg.installable) problems.push("package_not_installable");
    if (problems.length) return c.json({ error_code: "partner_release_not_allowed", problems }, 422);
    const key = await c.env.PLATFORM_DB.prepare(`SELECT public_key_b64url FROM extension_publisher_keys
      WHERE tenant_id=? AND space_id=? AND key_id=? AND publisher_id=? AND status='active'`)
      .bind(space.tenantId, spaceId, pkg.publisherKeyId, pkg.publisherId).first<{ public_key_b64url: string }>();
    if (!key) return c.json({ error_code: "partner_release_publisher_key_untrusted_or_revoked" }, 403);
    const existing = await c.env.PLATFORM_DB.prepare("SELECT id, artifact_sha256, manifest_json, status, only_client_link_id FROM partner_releases WHERE extension_id=? AND version=?")
      .bind(extensionId, version).first<{ id: string; artifact_sha256: string; manifest_json: string; status: string; only_client_link_id: string | null }>();
    if (existing) return existing.artifact_sha256 === pkg.artifactSha256 && existing.manifest_json === pkg.manifestJson
      && (existing.only_client_link_id ?? null) === onlyClient
      ? c.json({ id: existing.id, status: existing.status }) : c.json({ error_code: "partner_release_immutable_conflict" }, 409);
    const id = crypto.randomUUID();
    for (const path of pkg.artifactPaths)
      if (await writeImmutable(c.env.SCRIPTS_R2, `partner-releases/${id}/${path.slice(2)}`, pages[path]!) === "conflict")
        return c.json({ error_code: "partner_release_artifact_conflict" }, 409);
    await c.env.PLATFORM_DB.prepare(`INSERT INTO partner_releases (id,publisher_tenant_id,publisher_space_id,extension_id,version,
        manifest_json,artifact_sha256,artifact_paths_json,publisher_id,publisher_key_id,public_key_b64url,publisher_signature,
        publisher_payload_sha256,submitted_by,only_client_link_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, space.tenantId, spaceId, extensionId, version, pkg.manifestJson, pkg.artifactSha256, JSON.stringify(pkg.artifactPaths),
        pkg.publisherId, pkg.publisherKeyId, key.public_key_b64url, pkg.publisherSignature, pkg.publisherPayloadSha256,
        callerId(c) || "space-admin", onlyClient).run();
    return c.json({ id, status: "submitted" }, 201);
  });

  app.get(submissions, async c => {
    const spaceId = c.req.param("spaceId")!;
    const space = await host.adminSpace(c, spaceId);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const rows = await c.env.PLATFORM_DB.prepare(`SELECT id, extension_id, version, status, created_at FROM partner_releases
      WHERE publisher_tenant_id=? AND publisher_space_id=? ORDER BY created_at DESC LIMIT 100`).bind(space.tenantId, spaceId).all();
    return c.json({ releases: rows.results ?? [] });
  });

  app.get(review, async c => {
    if (!operator(c)) return c.json({ error_code: "forbidden" }, 403);
    const rows = await c.env.PLATFORM_DB.prepare(`SELECT id, publisher_space_id, extension_id, version, manifest_json, status, created_at
      FROM partner_releases WHERE status='submitted' ORDER BY created_at LIMIT 100`).all();
    // Anything once offered may be installed somewhere, so it stays on the screen to be paused.
    const live = await c.env.PLATFORM_DB.prepare(`SELECT id, publisher_space_id, extension_id, version, status, paused_at, created_at
      FROM partner_releases WHERE status IN ('listed','revoked') ORDER BY paused_at IS NULL, created_at DESC LIMIT 200`).all();
    return c.json({ releases: rows.results ?? [], live: live.results ?? [] });
  });

  app.patch(`${review}/:releaseId`, async c => {
    if (!operator(c)) return c.json({ error_code: "forbidden" }, 403);
    const body = await c.req.json<{ status?: unknown; paused?: unknown }>().catch(() => ({} as { status?: unknown; paused?: unknown }));
    const status = body.status;
    if (typeof body.paused === "boolean" && status === undefined) return setPaused(c, c.req.param("releaseId"), body.paused);
    if (status !== "listed" && status !== "rejected" && status !== "revoked") return c.json({ error_code: "bad_request" }, 400);
    // Revoked is final. Only a submitted release can be listed or rejected.
    const changed = await c.env.PLATFORM_DB.prepare(`UPDATE partner_releases SET status=?, reviewed_by=?, reviewed_at=datetime('now')
      WHERE id=? AND ${status === "revoked" ? "status!='revoked'" : "status='submitted'"}`)
      .bind(status, callerId(c) || "operator", c.req.param("releaseId")).run();
    return changed.meta.changes ? c.json({ id: c.req.param("releaseId"), status }) : c.json({ error_code: "partner_release_state_conflict" }, 409);
  });

  /** Every Space holding a copy: it trusted the publisher's key and has this version's files. */
  async function holders(env: T, release: Row): Promise<Array<{ tenantId: string; spaceId: string }>> {
    const rows = await env.PLATFORM_DB.prepare(`SELECT tenant_id, space_id FROM extension_publisher_keys WHERE key_id=? AND publisher_id=?`)
      .bind(release.publisher_key_id, release.publisher_id).all<{ tenant_id: string; space_id: string }>();
    const path = (JSON.parse(release.artifact_paths_json) as string[])[0];
    const found: Array<{ tenantId: string; spaceId: string }> = [];
    for (const row of rows.results ?? [])
      if (path && await env.SCRIPTS_R2?.head(`spaces/${row.space_id}/extensions/${release.extension_id}/${release.version}/${path.slice(2)}`))
        found.push({ tenantId: row.tenant_id, spaceId: row.space_id });
    return found;
  }

  /** Pausing again sends the notices again, which is how a failed one is retried. */
  async function setPaused(c: Context<{ Bindings: T }>, releaseId: string, paused: boolean) {
    const release = await c.env.PLATFORM_DB.prepare("SELECT * FROM partner_releases WHERE id=? AND status IN ('listed','revoked')")
      .bind(releaseId).first<Row>();
    if (!release) return c.json({ error_code: "partner_release_state_conflict" }, 409);
    await c.env.PLATFORM_DB.prepare(paused
      ? "UPDATE partner_releases SET paused_at=COALESCE(paused_at,datetime('now')), paused_by=? WHERE id=?"
      : "UPDATE partner_releases SET paused_at=NULL, paused_by=? WHERE id=?").bind(callerId(c) || "operator", releaseId).run();
    const notice = paused
      ? { title: "An add-on was paused", body: `Naelao paused ${release.extension_id} ${release.version} to keep you safe. Its screen and changes are stopped. Your data is kept.` }
      : { title: "An add-on works again", body: `Naelao turned ${release.extension_id} ${release.version} back on.` };
    let notified = 0, failed = 0;
    for (const space of await holders(c.env, release)) {
      const sent = await host.notify(c.env, space, { ...notice, related_id: `release:${releaseId}:${paused ? "paused" : "resumed"}` }).catch(() => false);
      if (sent) notified++; else failed++;
    }
    return c.json({ id: releaseId, paused, notified, notice_failed: failed });
  }

  // A Space sees a partner's releases only after it accepted that partner, and a release made for one client
  // is that client's alone.
  const offered = `SELECT p.*, a.name AS partner FROM partner_releases p
    JOIN spaces s ON s.id=p.publisher_space_id AND s.tenant_id=p.publisher_tenant_id AND s.status!='deleted'
    JOIN partner_accounts a ON a.space_id=p.publisher_space_id AND a.tenant_id=p.publisher_tenant_id AND a.status='approved'
    JOIN partner_clients l ON l.partner_space_id=p.publisher_space_id AND l.partner_tenant_id=p.publisher_tenant_id
      AND l.client_space_id=? AND l.client_tenant_id=? AND l.status='linked'
    WHERE p.status='listed' AND p.paused_at IS NULL AND (p.only_client_link_id IS NULL OR p.only_client_link_id=l.id)`;

  app.get(catalog, async c => {
    const spaceId = c.req.param("spaceId")!;
    const space = await host.adminSpace(c, spaceId);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const rows = await c.env.PLATFORM_DB.prepare(`${offered} ORDER BY p.extension_id, p.created_at DESC LIMIT 100`)
      .bind(spaceId, space.tenantId).all<Row & { partner: string }>();
    return c.json({ releases: (rows.results ?? []).map(row => {
      const manifest = validateExtensionManifest(JSON.parse(row.manifest_json));
      return { id: row.id, partner: row.partner, extension_id: row.extension_id, version: row.version,
        permissions: [...manifest.declaredPermissions].sort(), capabilities: [...manifest.capabilityRequirements].sort() };
    }) });
  });

  app.post(install, async c => {
    const spaceId = c.req.param("spaceId")!;
    const space = await host.adminSpace(c, spaceId);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const row = await c.env.PLATFORM_DB.prepare(`${offered} AND p.id=?`)
      .bind(spaceId, space.tenantId, c.req.param("releaseId")).first<Row>();
    if (!row) return c.json({ error_code: "not_found" }, 404);
    if (!c.env.SCRIPTS_R2) return c.json({ error_code: "partner_release_storage_unavailable" }, 503);

    // Verify the stored copy again: signature, digests and the rules, which may have tightened since listing.
    let paths: string[], manifest: ExtensionManifest, publicKey: ArrayBuffer;
    try {
      paths = JSON.parse(row.artifact_paths_json) as string[];
      manifest = validateExtensionManifest(JSON.parse(row.manifest_json));
      publicKey = decodeExtensionPublisherPublicKey(row.public_key_b64url);
    } catch { return c.json({ error_code: "partner_release_invalid" }, 409); }
    const pages = await readPages(c.env.SCRIPTS_R2, `partner-releases/${row.id}`, paths);
    if (!pages || manifest.id !== row.extension_id || manifest.bundle?.version !== row.version
      || await sha256(JSON.stringify(paths.map(path => [path, pages[path]]))) !== row.artifact_sha256
      || await sha256(extensionPublisherSigningPayload(row.manifest_json, pages)) !== row.publisher_payload_sha256
      || await extensionPublisherKeyId(publicKey) !== row.publisher_key_id
      || !await verifyExtensionPublisherRelease({ publicKeyRaw: publicKey, signature: row.publisher_signature,
        manifestJson: row.manifest_json, artifacts: pages }))
      return c.json({ error_code: "partner_release_invalid" }, 409);
    if (partnerReleaseProblems(manifest, pages).length) return c.json({ error_code: "partner_release_not_allowed" }, 422);

    // A partner release may never replace or "update" an extension this Space already has from another publisher.
    const keyIds = await host.existingKeyIds(c.env, space.tenantId, spaceId, row.extension_id);
    if (!keyIds) return c.json({ error_code: "partner_release_lookup_unavailable" }, 503);
    if (keyIds.some(keyId => keyId !== row.publisher_key_id)) return c.json({ error_code: "partner_extension_id_in_use" }, 409);

    const actor = callerId(c) || "space-admin";
    await c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO extension_publisher_keys
        (tenant_id,space_id,publisher_id,key_id,public_key_b64url,created_by) VALUES (?,?,?,?,?,?)`)
      .bind(space.tenantId, spaceId, row.publisher_id, row.publisher_key_id, row.public_key_b64url, actor).run();
    const trusted = await c.env.PLATFORM_DB.prepare(`SELECT publisher_id, status FROM extension_publisher_keys
      WHERE tenant_id=? AND space_id=? AND key_id=?`).bind(space.tenantId, spaceId, row.publisher_key_id)
      .first<{ publisher_id: string; status: string }>();
    if (trusted?.status !== "active" || trusted.publisher_id !== row.publisher_id)
      return c.json({ error_code: "partner_publisher_revoked_here" }, 403);

    const prefix = `spaces/${spaceId}/extensions/${row.extension_id}/${row.version}`;
    for (const path of paths) {
      const written = await writeImmutable(c.env.SCRIPTS_R2, `${prefix}/${path.slice(2)}`, pages[path]!);
      if (written === "conflict") return c.json({ error_code: "partner_release_artifact_conflict" }, 409);
      if (written === "written") await host.reportWrite(c.env, { tenantId: space.tenantId, spaceId, bundleId: row.extension_id,
        version: row.version, path: path.slice(2), bytes: new TextEncoder().encode(pages[path]!).byteLength });
    }
    const persisted = await host.persist(c.env, space.tenantId, spaceId, actor, {
      manifest, manifestJson: row.manifest_json, manifestSha256: "", artifactSha256: row.artifact_sha256, publisherId: row.publisher_id,
      publisherKeyId: row.publisher_key_id, publisherSignature: row.publisher_signature,
      publisherPayloadSha256: row.publisher_payload_sha256, artifactPaths: paths, installable: true,
    });
    if (!persisted.ok) return c.json({ error_code: `partner_release_${persisted.error}`, retryable: true }, 503);
    return c.json({ imported: persisted.imported, extension_id: row.extension_id, version: row.version,
      next_action: "review_and_install" });
  });
}
