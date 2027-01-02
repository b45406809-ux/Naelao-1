/**
 * Public forms for installed extensions. An owner or admin publishes a declared form; strangers reach it through the
 * forms Pages project (apps/forms), which forwards only to /public-forms/:key here (spaces has no public address).
 * Naelao draws the page from the declared fields, so no extension HTML, style or script runs on that address, which
 * holds no cookie or token. An accepted answer is one row in the extension's own table, marked `outside_content`.
 *
 * Kept in R2 (no migration): public-forms/<key>.json, and public-forms-index/<tenant>/<space>/<installation>/<gadget>.<form>.
 */
import type { Context, Hono } from "hono";
import { extensionFormRecord, type ExtensionForm, type ExtensionFormField } from "@naelao/agent-sdk";
import { deriveSubkey, readBoundedRequestBytes, requireInternalHmac, upgradeInternalRequest } from "@naelao/http";
import { getPlanLimits, isPlanTier, payerTier } from "@naelao/entitlements";
import { traced } from "@naelao/tracing";
import type { Env } from "../index.js";
import { gadgetActorId } from "../do/MicroAppDO.js";
import { requireSpaceMembership } from "../space-auth.js";
import { getDOName, signHmac } from "@naelao/crypto";
import { extensionRuntimeWork, releaseRuntimeWorkAfterResponse } from "./gadget-mcp.js";

type Ctx = Context<{ Bindings: Env }>;
type ProjectGate = (c: Ctx, spaceId: string, projectId: string) => Promise<Response | null>;

interface PublishedForm { key: string; tenantId: string; spaceId: string; projectId: string; installationId: string;
  gadgetId: string; appId: string; form: ExtensionForm; publishedBy: string; publishedAt: string }

const VISITOR_TRIES_PER_HOUR = 30;
const VISITOR_ANSWERS_PER_HOUR = 5;
const KEY = /^[a-f0-9]{32}$/;
const ID = /^[a-z][a-z0-9_-]{0,63}$/;

const recordPath = (key: string) => `public-forms/${key}.json`;
const indexPrefix = (tenantId: string, spaceId: string, installationId?: string) =>
  `public-forms-index/${tenantId}/${spaceId}/${installationId ? `${installationId}/` : ""}`;

const configured = (env: Env) => env.EXTENSION_PUBLIC_FORMS_ENABLED === "true" && Boolean(env.SCRIPTS_R2 && env.PUBLIC_FORMS_URL
  && env.PUBLIC_FORMS_TURNSTILE_SITE_KEY && env.PUBLIC_FORMS_TURNSTILE_SECRET_KEY);
const publicUrl = (env: Env, key: string) => `${env.PUBLIC_FORMS_URL!.replace(/\/+$/, "")}/f/${key}`;

interface Installed { projectId: string; instanceKey: string; gadgets: Array<{ id: string; forms: ExtensionForm[] }> }

export async function installation(env: Env, tenantId: string, spaceId: string, installationId: string, includeDisabled = false) {
  const name = await getDOName("space", spaceId, tenantId, env.PLATFORM_SECRET);
  const stub = env.SPACE_DO.get(env.SPACE_DO.idFromName(name));
  const query = new URLSearchParams({ instance_id: installationId, tenant_id: tenantId, space_id: spaceId, ...(includeDisabled ? { include_disabled: "1" } : {}) });
  return traced(stub).fetch(await upgradeInternalRequest(new Request(`http://space-do/workflow-installation?${query}`), env.PLATFORM_SECRET));
}
/** Neither active nor paused. */
const removed = async (env: Env, tenantId: string, spaceId: string, installationId: string) => (await installation(env, tenantId, spaceId, installationId, true)).status === 404;

/** The installation as it is now, or why it may not take answers. */
async function installedForms(env: Env, tenantId: string, spaceId: string, installationId: string): Promise<Installed | { error: string; status: 403 | 404 | 503 }> {
  const response = await installation(env, tenantId, spaceId, installationId);
  if (!response.ok) return { error: "extension_installation_unavailable", status: response.status === 404 ? 404 : 503 };
  const value = await response.json<{ instance?: { instance_id?: string; tenant_id?: string; space_id?: string; project_id?: string | null; instance_key?: string | null; status?: string; scope?: string };
    manifest?: { capabilityRequirements?: string[]; bundle?: { primitives?: Array<{ id: string; kind: string; forms?: ExtensionForm[] }> } };
    release?: { signatureValid?: boolean; dependenciesResolved?: boolean; publisher?: { keyId?: string; revoked?: boolean } } | null }>();
  const instance = value.instance;
  if (typeof value.release?.publisher?.keyId === "string") {
    const active = await env.PLATFORM_DB.prepare(`SELECT 1 AS active FROM extension_publisher_keys
      WHERE tenant_id=? AND space_id=? AND key_id=? AND status='active'`).bind(tenantId, spaceId, value.release.publisher.keyId).first();
    if (!active) return { error: "extension_publisher_revoked", status: 403 };
  }
  if (!instance || instance.instance_id !== installationId || instance.tenant_id !== tenantId || instance.space_id !== spaceId
    || !instance.project_id || instance.status !== "active" || instance.scope !== "PROJECT_BOUND"
    || value.release?.signatureValid !== true || value.release.dependenciesResolved !== true || value.release.publisher?.revoked)
    return { error: "extension_installation_unavailable", status: 403 };
  const gadgets = value.manifest?.capabilityRequirements?.includes("extension.public.form")
    ? (value.manifest.bundle?.primitives ?? []).filter(part => part.kind === "gadget" && part.forms?.length).map(part => ({ id: part.id, forms: part.forms! }))
    : [];
  return { projectId: instance.project_id, instanceKey: instance.instance_key || "default", gadgets };
}

export async function activeSpace(db: D1Database, tenantId: string, spaceId: string) {
  const space = await db.prepare(`SELECT s.name FROM spaces s JOIN orgs o ON o.id=s.tenant_id
    WHERE s.id=? AND s.tenant_id=? AND s.status='active' AND o.status='active'`).bind(spaceId, tenantId).first<{ name: string }>();
  return space ? { name: space.name, plan_tier: await payerTier(db, tenantId, { spaceId }) as string } : null;
}
export const limitsOf = (tier: string | null) => getPlanLimits(isPlanTier(tier ?? "") ? tier as Parameters<typeof getPlanLimits>[0] : "free");

async function published(env: Env, tenantId: string, spaceId: string, installationId: string, gadgetId: string, formId: string): Promise<PublishedForm | null> {
  const index = await env.SCRIPTS_R2!.get(indexPrefix(tenantId, spaceId, installationId) + `${gadgetId}.${formId}`);
  if (!index) return null;
  const record = await env.SCRIPTS_R2!.get(recordPath(await index.text()));
  return record ? JSON.parse(await record.text()) as PublishedForm : null;
}

/** Called when an extension is removed: its forms stop at once. */
export async function removePublicForms(env: Env, tenantId: string, spaceId: string, installationId: string): Promise<void> {
  if (!env.SCRIPTS_R2) return;
  const listed = await env.SCRIPTS_R2.list({ prefix: indexPrefix(tenantId, spaceId, installationId) });
  for (const item of listed.objects) {
    const index = await env.SCRIPTS_R2.get(item.key);
    if (index) await env.SCRIPTS_R2.delete(recordPath(await index.text()));
    await env.SCRIPTS_R2.delete(item.key);
  }
}

function registerOwnerRoutes(app: Hono<{ Bindings: Env }>, manageable: ProjectGate): void {
  const base = "/spaces/:spaceId/projects/:projectId/extensions/:installationId/forms";
  const one = `${base}/:gadgetId/:formId`;
  for (const path of [base, one]) {
    app.use(path, requireInternalHmac(c => (c as unknown as Ctx).env.PLATFORM_SECRET ?? ""));
    app.use(path, requireSpaceMembership({ GET: "admin", POST: "admin", DELETE: "admin" }));
  }
  const open = async (c: Ctx): Promise<Response | { tenantId: string; spaceId: string; installationId: string; installed: Installed }> => {
    if (c.env.EXTENSION_PUBLIC_FORMS_ENABLED !== "true" || !c.env.SCRIPTS_R2) return c.json({ error_code: "extension_public_forms_unavailable" }, 404);
    const spaceId = c.req.param("spaceId") ?? "", projectId = c.req.param("projectId") ?? "", installationId = c.req.param("installationId") ?? "";
    const denied = await manageable(c, spaceId, projectId);
    if (denied) return denied;
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId || !/^[A-Za-z0-9._:-]{1,768}$/.test(installationId) || !await activeSpace(c.env.PLATFORM_DB, tenantId, spaceId))
      return c.json({ error_code: "space_not_found" }, 404);
    const installed = await installedForms(c.env, tenantId, spaceId, installationId);
    if ("error" in installed) return c.json({ error_code: installed.error }, installed.status);
    if (installed.projectId !== projectId) return c.json({ error_code: "extension_installation_unavailable" }, 404);
    return { tenantId, spaceId, installationId, installed };
  };

  app.get(base, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId, installed } = here;
    const forms = await Promise.all(installed.gadgets.flatMap(gadget => gadget.forms.map(async form => {
      const live = await published(c.env, tenantId, spaceId, installationId, gadget.id, form.id);
      return { gadget_id: gadget.id, form_id: form.id, title: form.title, intro: form.intro ?? null,
        fields: form.fields.map(field => ({ label: field.label, type: field.type, required: field.required === true })),
        url: live ? publicUrl(c.env, live.key) : null, changed: Boolean(live) && JSON.stringify(live!.form) !== JSON.stringify(form) };
    })));
    c.header("cache-control", "no-store");
    return c.json({ forms, ready: configured(c.env) });
  });

  app.post(one, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId, installed } = here;
    if (!configured(c.env)) return c.json({ error_code: "public_forms_not_set_up" }, 503);
    const gadgetId = c.req.param("gadgetId") ?? "", formId = c.req.param("formId") ?? "";
    const form = installed.gadgets.find(gadget => gadget.id === gadgetId)?.forms.find(item => item.id === formId);
    if (!form) return c.json({ error_code: "extension_form_not_found" }, 404);
    const appId = installed.instanceKey !== "default" ? `${installed.instanceKey}_${gadgetId}` : gadgetId;
    if (!ID.test(appId)) return c.json({ error_code: "extension_gadget_identity_invalid" }, 400);
    const before = await published(c.env, tenantId, spaceId, installationId, gadgetId, formId);
    if (!before) {
      const space = await activeSpace(c.env.PLATFORM_DB, tenantId, spaceId);
      const limit = limitsOf(space?.plan_tier ?? null).public_forms;
      let listed = (await c.env.SCRIPTS_R2!.list({ prefix: indexPrefix(tenantId, spaceId) })).objects;
      if (listed.length >= limit) {
        // An extension that went away with its Project left its forms behind: they must not use up the plan.
        const gone = new Set<string>();
        for (const id of new Set(listed.map(item => item.key.split("/")[3]!)))
          if (await removed(c.env, tenantId, spaceId, id)) { gone.add(id); await removePublicForms(c.env, tenantId, spaceId, id); }
        listed = listed.filter(item => !gone.has(item.key.split("/")[3]!));
      }
      const count = listed.length;
      if (count >= limit) return c.json({ error_code: "plan_limit_reached", message: `Your plan allows ${limit} published ${limit === 1 ? "form" : "forms"}.` }, 402);
    }
    // Publishing again keeps the address people already have.
    const key = before?.key ?? crypto.randomUUID().replaceAll("-", "");
    const record: PublishedForm = { key, tenantId, spaceId, projectId: installed.projectId, installationId, gadgetId, appId, form,
      publishedBy: c.req.header("x-naelao-user-id") ?? "", publishedAt: new Date().toISOString() };
    await c.env.SCRIPTS_R2!.put(recordPath(key), JSON.stringify(record));
    await c.env.SCRIPTS_R2!.put(indexPrefix(tenantId, spaceId, installationId) + `${gadgetId}.${formId}`, key);
    return c.json({ url: publicUrl(c.env, key) }, 201);
  });

  // Taking a form down never depends on the extension still being healthy.
  app.delete(one, async c => {
    const spaceId = c.req.param("spaceId") ?? "", projectId = c.req.param("projectId") ?? "";
    const denied = await manageable(c, spaceId, projectId);
    if (denied) return denied;
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const installationId = c.req.param("installationId") ?? "", gadgetId = c.req.param("gadgetId") ?? "", formId = c.req.param("formId") ?? "";
    if (!tenantId || !c.env.SCRIPTS_R2 || !ID.test(gadgetId) || !ID.test(formId)) return c.json({ error_code: "extension_form_not_found" }, 404);
    const live = await published(c.env, tenantId, spaceId, installationId, gadgetId, formId);
    if (!live || live.projectId !== projectId) return c.json({ error_code: "extension_form_not_found" }, 404);
    await c.env.SCRIPTS_R2.delete(recordPath(live.key));
    await c.env.SCRIPTS_R2.delete(indexPrefix(tenantId, spaceId, installationId) + `${gadgetId}.${formId}`);
    return c.json({ removed: true });
  });
}

export const escape = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

export function page(title: string, body: string, status = 200, formTargets = ""): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escape(title)}</title><style>
:root{color-scheme:light dark}body{margin:0;font:16px/1.45 system-ui,sans-serif}main{max-width:26rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.35rem;margin:0 0 .5rem}p{margin:.5rem 0}label{display:block;margin:1rem 0 .3rem;font-weight:600}
input:not([type=checkbox]),textarea,select{box-sizing:border-box;width:100%;font:inherit;padding:.6rem;border:1px solid #8888;border-radius:8px;background:transparent;color:inherit}
label.check{display:flex;gap:.5rem;align-items:center;font-weight:400}button{margin-top:1rem;width:100%;font:inherit;font-weight:600;padding:.75rem;border:0;border-radius:8px;background:CanvasText;color:Canvas}
.small{font-size:.8rem;opacity:.7;margin-top:1.5rem}option{color:#000}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-robots-tag": "noindex",
    "content-security-policy": `default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; form-action 'self'${formTargets}; base-uri 'none'; frame-ancestors 'none'`,
  } });
}
const message = (title: string, text: string, status: number) => page(title, `<h1>${escape(title)}</h1><p>${escape(text)}</p>`, status);
const closed = () => message("Form not available", "This form is closed or the address is wrong.", 404);
const back = (text: string, status: number) => message("Not sent", `${text} Use your browser's back button to try again.`, status);

export function control(field: ExtensionFormField): string {
  const name = escape(field.name), label = escape(field.label), need = field.required ? " required" : "";
  if (field.type === "yes_no") return `<label class="check"><input type="checkbox" name="${name}" value="yes"${need}> ${label}</label>`;
  const input = field.type === "long_text" ? `<textarea id="f_${name}" name="${name}" rows="5" maxlength="2000"${need}></textarea>`
    : field.type === "choice" ? `<select id="f_${name}" name="${name}"${need}><option value=""></option>${field.options!.map(option => `<option value="${escape(option)}">${escape(option)}</option>`).join("")}</select>`
    : `<input id="f_${name}" name="${name}" maxlength="200" type="${field.type === "email" ? "email" : field.type === "phone" ? "tel" : field.type === "number" ? "number" : "text"}"${field.type === "number" ? ' step="any"' : ""}${need}>`;
  return `<label for="f_${name}">${label}${field.required ? "" : " (optional)"}</label>${input}`;
}

/** The published form, when everything behind it is still as the owner saw it. */
async function openForm(env: Env, key: string) {
  if (!configured(env) || !KEY.test(key)) return null;
  const object = await env.SCRIPTS_R2!.get(recordPath(key));
  if (!object) return null;
  const record = JSON.parse(await object.text()) as PublishedForm;
  const space = await activeSpace(env.PLATFORM_DB, record.tenantId, record.spaceId);
  if (!space) return null;
  const installed = await installedForms(env, record.tenantId, record.spaceId, record.installationId);
  if ("error" in installed || installed.projectId !== record.projectId) return null;
  const now = installed.gadgets.find(gadget => gadget.id === record.gadgetId)?.forms.find(item => item.id === record.form.id);
  return now && JSON.stringify(now) === JSON.stringify(record.form) ? { record, space } : null;
}

export async function within(db: D1Database, spaceId: string, bucket: string, limit: number, windowSeconds: number): Promise<boolean> {
  const window = Math.floor(Date.now() / 1000 / windowSeconds);
  const row = await db.prepare(`INSERT INTO website_widget_usage (space_id, bucket, count, expires_at) VALUES (?, ?, 1, ?)
    ON CONFLICT (space_id, bucket) DO UPDATE SET count = count + 1 RETURNING count`)
    .bind(spaceId, `${bucket}:${window}`, (window + 2) * windowSeconds).first<{ count: number }>();
  return !!row && row.count <= limit;
}

async function human(env: Env, response: string, ip: string): Promise<boolean> {
  if (!response || response.length > 2048) return false;
  try {
    const answer = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", signal: AbortSignal.timeout(8_000),
      body: new URLSearchParams({ secret: env.PUBLIC_FORMS_TURNSTILE_SECRET_KEY!, response, remoteip: ip }) });
    if (!answer.ok) return false;
    const result = await answer.json<{ success?: boolean; hostname?: string }>();
    return result.success === true && result.hostname === new URL(env.PUBLIC_FORMS_URL!).hostname;
  } catch { return false; }
}

function registerVisitorRoutes(app: Hono<{ Bindings: Env }>): void {
  app.get("/public-forms/:key", async c => {
    const open = await openForm(c.env, c.req.param("key"));
    if (!open) return closed();
    const { record, space } = open, { form } = record;
    return page(form.title, `<h1>${escape(form.title)}</h1>${form.intro ? `<p>${escape(form.intro)}</p>` : ""}
<form method="post" action="/f/${record.key}" accept-charset="utf-8">${form.fields.map(control).join("")}
<div class="cf-turnstile" data-sitekey="${escape(c.env.PUBLIC_FORMS_TURNSTILE_SITE_KEY!)}" style="margin-top:1rem"></div>
<button type="submit">Send</button></form>
<p class="small">This form is run by ${escape(space.name)}, using Naelao. Never enter a password or card number here.</p>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`);
  });

  app.post("/public-forms/:key", async c => {
    const open = await openForm(c.env, c.req.param("key"));
    if (!open) return closed();
    const { record, space } = open;
    if (c.req.header("origin") !== new URL(c.env.PUBLIC_FORMS_URL!).origin) return back("This came from another site.", 403);
    const ip = c.req.header("cf-connecting-ip")?.trim().slice(0, 128);
    if (!ip) return back("Something went wrong.", 503);
    // Keyed, so the stored bucket cannot be turned back into an address by trying them all.
    const visitor = await signHmac(JSON.stringify(["public-form-visitor-v1", record.key, ip]), await deriveSubkey(c.env.PLATFORM_SECRET, "page_client"));
    const db = c.env.PLATFORM_DB;
    if (!await within(db, record.spaceId, `form-try:${visitor}`, VISITOR_TRIES_PER_HOUR, 3600)) return back("Too many tries. Wait an hour.", 429);
    if (!c.req.header("content-type")?.startsWith("application/x-www-form-urlencoded")) return back("Something went wrong.", 415);
    let sent: URLSearchParams;
    try { sent = new URLSearchParams(new TextDecoder().decode(await readBoundedRequestBytes(c.req.raw, 64 * 1024))); }
    catch { return back("That is too much text.", 413); }
    if (!await human(c.env, sent.get("cf-turnstile-response") ?? "", ip)) return back("The human check did not pass.", 403);
    const answer = extensionFormRecord(record.form, name => sent.get(name));
    if ("field" in answer) return back(`Check "${record.form.fields.find(field => field.name === answer.field)?.label}".`, 400);
    const row = Object.fromEntries(Object.entries(answer.record).map(([name, value]) => [name, typeof value === "boolean" ? Number(value) : value]));
    if (!Object.keys(row).length) return back("Fill in at least one field.", 400);
    const limits = limitsOf(space.plan_tier);
    if (!await within(db, record.spaceId, `form-answer:${visitor}`, VISITOR_ANSWERS_PER_HOUR, 3600)) return back("Too many answers. Wait an hour.", 429);
    if (!await within(db, record.spaceId, `form-day:${record.key}`, limits.public_form_daily_submissions, 86400)) return back("This form is full for today.", 429);

    const { tenantId, spaceId, projectId, installationId, appId } = record;
    const work = { tenantId, spaceId, projectId, installationId, workId: crypto.randomUUID(), workKind: "gadget" as const };
    const admitted = await extensionRuntimeWork(c.env, { action: "acquire", ...work });
    if (admitted.acquired !== true) return closed();
    const release = () => extensionRuntimeWork(c.env, { action: "release", ...work });
    try {
      const actor = gadgetActorId(c.env.MICRO_APP_DO, { scope: "PROJECT_BOUND", spaceId, projectId, appId });
      const saved = await traced(c.env.MICRO_APP_DO.get(actor)).fetch(await upgradeInternalRequest(new Request("http://micro-app/mcp", {
        method: "POST", headers: { "content-type": "application/json", "x-naelao-user-id": "form:public", "x-naelao-outside-content": "public_form",
          "x-naelao-installation-id": installationId, "x-naelao-storage-limit-bytes": String(limits.extension_storage_mb * 1024 * 1024) },
        body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name: `app_${appId}_insert`, arguments: { table: record.form.table, record: row } } }),
      }), c.env.PLATFORM_SECRET));
      const body = await saved.json<{ error?: unknown }>().catch(() => ({ error: "unreadable" }));
      const response = !saved.ok || body.error ? back("This form could not save your answer.", 503) : message("Sent", "Thank you. Your answer was received.", 200);
      return await releaseRuntimeWorkAfterResponse(response, release);
    } catch (error) { await release(); throw error; }
  });
}

export function registerExtensionFormRoutes(app: Hono<{ Bindings: Env }>, manageable: ProjectGate): void {
  registerOwnerRoutes(app, manageable);
  registerVisitorRoutes(app);
}
