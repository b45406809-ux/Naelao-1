/** An extension a bot wrote for this Project, waiting for a person. The bot can only save a draft. An owner or admin
 * sees what it will be able to access and adds it; only then does the host sign it, with a key made for that one
 * install and thrown away, and send it through the ordinary install route. */
import type { Context, Hono } from "hono";
import {
  canonicalExtensionManifestForPublisher, COURSE_BUSINESS_EXTENSIONS, checkProjectInstallArtifacts, checkProjectInstallRules, describeExtensionAccess,
  explainExtensionError, exportExtensionPublisherPublicKey, extensionPublisherKeyId, decodeExtensionPublisherPublicKey,
  generateExtensionPublisherKeyPair, signExtensionPublisherRelease, TIMED_WORKFLOW_TOOLS, validateProjectInstallManifest,
} from "@naelao/agent-sdk";
import { mintInternalToken, readBoundedRequestText, requireInternalHmac, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import { extensionAppOptions } from "../extension-apps.js";
import { requireSpaceMembership, resolveEndUserSpaceRole } from "../space-auth.js";
import type { Env } from "../index.js";

/** The publisher of everything a Space made for itself. Never shared or sold across customers. */
export const SELF_PUBLISHER_ID = "pub_self";
const MAX_DRAFTS = 10;
/** Add-ons Naelao built with this SDK. Adding one goes through the same look-then-add step as a bot's draft. */
const BUILT_IN_DRAFTS = { "course-business": COURSE_BUSINESS_EXTENSIONS } as const;
const ID = /^[A-Za-z0-9._:-]{1,160}$/;

interface Draft { createdBy: string; createdAt: string; manifest: unknown; artifacts: Record<string, string> }
type Ctx = Context<{ Bindings: Env }>;
type ProjectGate = (c: Ctx, spaceId: string, projectId: string) => Promise<Response | null>;

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
  .map(byte => byte.toString(16).padStart(2, "0")).join("");
const folder = (tenantId: string, spaceId: string, projectId: string) => `extension-drafts/${tenantId}/${spaceId}/${projectId}/`;

/** What a bot may put in a draft: screens, its own tables, and workflows that cannot send or change anything
 * outside them. Anything more needs a person to package and sign it. This keeps the list they approve complete. */
function beyondDraft(manifest: ReturnType<typeof validateProjectInstallManifest>): string | null {
  const parts = manifest.bundle?.primitives ?? [];
  if (parts.some(part => part.kind === "workflow" && part.toolNames.some(name => !TIMED_WORKFLOW_TOOLS.includes(name)))) return "extension_draft_tool_not_allowed";
  if (parts.some(part => part.kind !== "canvas" && part.kind !== "gadget" && part.kind !== "workflow") || manifest.resourceRequirements?.length
    || parts.some(part => part.kind === "gadget" && (part.forms || part.site || part.memberPages || part.shared))
    || parts.some(part => part.kind === "canvas" && part.gadgetReads?.some(grant => grant.from)) || manifest.dependencies?.length || manifest.shared_filesystem || manifest.settingsSchema || manifest.channels?.length) return "extension_draft_part_not_allowed";
  return null;
}

export function registerExtensionDraftRoutes(app: Hono<{ Bindings: Env }>, manageable: ProjectGate): void {
  const on = (c: Ctx) => c.env.EXTENSION_DRAFTS_ENABLED === "true" && Boolean(c.env.SCRIPTS_R2);
  const off = (c: Ctx) => c.json({ error_code: "extension_drafts_unavailable" }, 404);
  const where = (c: Ctx) => ({ tenantId: c.req.header("x-naelao-tenant-id") ?? "", spaceId: c.req.param("spaceId") ?? "", projectId: c.req.param("projectId") ?? "" });

  // From the bot. Internal only: the router never forwards /internal.
  app.use("/internal/spaces/:spaceId/projects/:projectId/extension-drafts", requireInternalHmac(c => c.env.PLATFORM_SECRET ?? ""));
  app.post("/internal/spaces/:spaceId/projects/:projectId/extension-drafts", async c => {
    if (!on(c)) return off(c);
    const { tenantId, spaceId, projectId } = where(c);
    if (![tenantId, spaceId, projectId].every(value => ID.test(value))) return c.json({ error_code: "bad_request" }, 400);
    const owned = await c.env.PLATFORM_DB.prepare("SELECT 1 AS found FROM spaces WHERE id=? AND tenant_id=? AND status='active'").bind(spaceId, tenantId).first();
    if (!owned) return c.json({ error_code: "not_found" }, 404);
    let body: { manifest?: unknown; artifacts?: unknown };
    try { body = JSON.parse(await readBoundedRequestText(c.req.raw, 3_000_000)) ?? {}; }
    catch { return c.json({ error_code: "bad_request" }, 400); }
    const refused = (code: string) => c.json({ error_code: code, hint: explainExtensionError(code) }, 400);
    let manifest;
    try { manifest = validateProjectInstallManifest(body.manifest); checkProjectInstallRules(manifest); }
    catch (error) { return refused(error instanceof Error ? error.message : "invalid_manifest"); }
    const beyond = beyondDraft(manifest);
    if (beyond) return refused(beyond);
    const problem = checkProjectInstallArtifacts(manifest, body.artifacts);
    if (problem) return refused(problem);
    const artifacts = body.artifacts as Record<string, string>;
    const sizes = Object.values(artifacts).map(source => typeof source === "string" ? new TextEncoder().encode(source).byteLength : Infinity);
    if (sizes.some(size => !size || size > 512_000) || sizes.reduce((sum, size) => sum + size, 0) > 2_000_000) return refused("extension_artifact_size_limit");
    const prefix = folder(tenantId, spaceId, projectId);
    const held = await c.env.SCRIPTS_R2!.list({ prefix, limit: MAX_DRAFTS + 1 });
    // One draft per extension: a newer one replaces it.
    const draftId = (await sha256(manifest.id)).slice(0, 32);
    if (held.objects.length >= MAX_DRAFTS && !held.objects.some(object => object.key === `${prefix}${draftId}.json`))
      return c.json({ error_code: "extension_draft_limit" }, 409);
    const draft: Draft = { createdBy: c.req.header("x-naelao-user-id") ?? "", createdAt: new Date().toISOString(), manifest: body.manifest, artifacts };
    await c.env.SCRIPTS_R2!.put(`${prefix}${draftId}.json`, JSON.stringify(draft));
    return c.json({ draft_id: draftId, access: describeExtensionAccess(manifest) }, 201);
  });

  const root = "/spaces/:spaceId/projects/:projectId/extension-drafts";
  for (const path of [root, `${root}/:draftId`, `${root}/:draftId/install`, `${root}/built-in/:name`]) {
    app.use(path, requireInternalHmac(c => c.env.PLATFORM_SECRET ?? ""));
    app.use(path, requireSpaceMembership({ GET: "admin", POST: "admin", DELETE: "admin" }));
  }
  /** As the install route does: only an owner or admin of this Space, and only on a Project they manage. */
  const refusal = async (c: Ctx): Promise<Response | null> => {
    const { tenantId, spaceId, projectId } = where(c);
    let role = c.req.header("x-naelao-role") ?? "";
    if (role === "product_end_user") role = await resolveEndUserSpaceRole(c.env.PLATFORM_DB, spaceId, c.req.header("x-naelao-user-id") ?? "", tenantId) ?? "";
    if (role !== "owner" && role !== "admin") return c.json({ error_code: "space_admin_required" }, 403);
    return manageable(c, spaceId, projectId);
  };
  const load = async (c: Ctx) => {
    const { tenantId, spaceId, projectId } = where(c), draftId = c.req.param("draftId") ?? "";
    if (!/^[a-f0-9]{32}$/.test(draftId)) return null;
    const key = `${folder(tenantId, spaceId, projectId)}${draftId}.json`;
    const text = await (await c.env.SCRIPTS_R2!.get(key))?.text();
    return text === undefined ? null : { key, text, draft: JSON.parse(text) as Draft };
  };

  app.get(root, async c => {
    if (!on(c)) return off(c);
    const { tenantId, spaceId, projectId } = where(c);
    const denied = await refusal(c);
    if (denied) return denied;
    const held = await c.env.SCRIPTS_R2!.list({ prefix: folder(tenantId, spaceId, projectId), limit: MAX_DRAFTS });
    const drafts = [];
    for (const object of held.objects) {
      const text = await (await c.env.SCRIPTS_R2!.get(object.key))?.text();
      if (text === undefined) continue;
      const draft = JSON.parse(text) as Draft, manifest = validateProjectInstallManifest(draft.manifest);
      drafts.push({ draft_id: object.key.slice(-37, -5), sha256: await sha256(text), extension_id: manifest.id,
        name: manifest.id.replace(/^ext_/, "").replace(/[_-]/g, " "), created_at: draft.createdAt, access: describeExtensionAccess(manifest),
        ...(manifest.bundle?.apps?.length ? { apps: await extensionAppOptions(c.env.PLATFORM_DB, tenantId, spaceId, manifest.bundle.apps) } : {}) });
    }
    return c.json({ drafts, built_in: c.env.EXTENSION_SITES_ENABLED === "true" ? Object.keys(BUILT_IN_DRAFTS) : [] });
  });

  app.post(`${root}/built-in/:name`, async c => {
    if (!on(c)) return off(c);
    const name = c.req.param("name") ?? "";
    if (!Object.hasOwn(BUILT_IN_DRAFTS, name) || c.env.EXTENSION_SITES_ENABLED !== "true") return c.json({ error_code: "extension_draft_not_found" }, 404);
    const denied = await refusal(c);
    if (denied) return denied;
    const { tenantId, spaceId, projectId } = where(c);
    for (const built of BUILT_IN_DRAFTS[name as keyof typeof BUILT_IN_DRAFTS]) {
      const draft: Draft = { createdBy: c.req.header("x-naelao-user-id") ?? "", createdAt: new Date().toISOString(), manifest: built.manifest, artifacts: { ...built.artifacts } };
      await c.env.SCRIPTS_R2!.put(`${folder(tenantId, spaceId, projectId)}${(await sha256(built.manifest.id)).slice(0, 32)}.json`, JSON.stringify(draft));
    }
    return c.json({ drafted: true }, 201);
  });

  app.delete(`${root}/:draftId`, async c => {
    if (!on(c)) return off(c);
    const denied = await refusal(c);
    if (denied) return denied;
    const found = await load(c);
    if (found) await c.env.SCRIPTS_R2!.delete(found.key);
    return c.json({ deleted: Boolean(found) });
  });

  app.post(`${root}/:draftId/install`, async c => {
    if (!on(c)) return off(c);
    const { tenantId, spaceId, projectId } = where(c), userId = c.req.header("x-naelao-user-id") ?? "";
    const denied = await refusal(c);
    if (denied) return denied;
    const body = await c.req.json<{ sha256?: unknown; apps?: unknown }>().catch(() => ({} as { sha256?: unknown; apps?: unknown }));
    const found = await load(c);
    if (!found) return c.json({ error_code: "extension_draft_not_found" }, 404);
    // The person approved what they were shown; a draft replaced since then needs a new look.
    if (body.sha256 !== await sha256(found.text)) return c.json({ error_code: "extension_draft_changed" }, 409);
    if (!userId) return c.json({ error_code: "forbidden" }, 403);
    const keys = await generateExtensionPublisherKeyPair();
    const publicKey = await exportExtensionPublisherPublicKey(keys.publicKey);
    const keyId = await extensionPublisherKeyId(decodeExtensionPublisherPublicKey(publicKey));
    await c.env.PLATFORM_DB.prepare(`INSERT INTO extension_publisher_keys(tenant_id,space_id,publisher_id,key_id,public_key_b64url,created_by)
      VALUES(?,?,?,?,?,?) ON CONFLICT(tenant_id,space_id,key_id) DO NOTHING`).bind(tenantId, spaceId, SELF_PUBLISHER_ID, keyId, publicKey, userId).run();
    const signed = await signExtensionPublisherRelease({ privateKey: keys.privateKey, publicKey: keys.publicKey,
      manifestJson: canonicalExtensionManifestForPublisher(found.draft.manifest), artifacts: found.draft.artifacts });
    const headers = new Headers(c.req.raw.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    headers.set("x-naelao-internal-token", await mintInternalToken(c.env.PLATFORM_SECRET, tenantId));
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/\/extension-drafts\/[^/]+\/install$/, "/extensions");
    const request = await signInternalRequest(new Request(url, { method: "POST", headers, body: JSON.stringify({
      manifest: found.draft.manifest, artifacts: found.draft.artifacts, instanceKey: "default", apps: body.apps,
      publisherSignature: { key_id: signed.keyId, signature: signed.signature } }) }), c.env.PLATFORM_SECRET);
    const installed = await traced({ fetch: (next: Request) => Promise.resolve(app.fetch(next, c.env)) }).fetch(request);
    if (installed.ok) await c.env.SCRIPTS_R2!.delete(found.key);
    return new Response(installed.body, { status: installed.status, headers: installed.headers });
  });
}
