/**
 * Members' sites for installed extensions (master spec Part 37). An owner or admin publishes the site an extension
 * declares; strangers see its products and checkout, and only a paying member gets the pages other add-ons in the same
 * Project plug in (lessons, a chat). Naelao draws every page from rows of those add-ons' tables on a separate address (apps/sites), so no extension HTML, style
 * or script runs there. What is on sale and its price are fixed at publish time. Who has paid is kept here, not in the
 * extension's tables, so neither a screen nor a bot can give access; the `members` table is a copy for reading.
 *
 * Kept in R2 (no migration):
 *   public-sites/<key>.json                                   the published site (kept when taken down)
 *   public-sites-data/<tenant>/<space>/<installation>/site     its key
 *   …/<installation>/members/<emailHash>/profile|<productId>   one object per grant
 *   …/<installation>/orders/<paymentRef>                       one purchase: who, what and at what price
 *   public-sites-data/<tenant>/<space>/account                 the Space's connected Whop account
 */
import type { Context, Hono } from "hono";
import { withReceipt } from "@naelao/idempotency";
import { extensionFormRecord, extensionSiteProblem, extensionSiteProducts, type ExtensionMemberPages, type ExtensionSite, type ExtensionSiteProduct } from "@naelao/agent-sdk";
import { getDOName, signHmac, verifyHmac } from "@naelao/crypto";
import { deriveSubkey, readBoundedRequestBytes, requireInternalHmac, upgradeInternalRequest } from "@naelao/http";
import { errorLabel } from "@naelao/http";
import { recordAudit, writeAudit } from "@naelao/security";
import { traced } from "@naelao/tracing";
import type { Env } from "../index.js";
import { gadgetActorId } from "../do/MicroAppDO.js";
import { requireSpaceMembership } from "../space-auth.js";
import { extensionRuntimeWork } from "./gadget-mcp.js";
import { projectExtensions } from "../project-extensions.js";
import { sharingIsOff } from "./extension-sharing.js";
import { activeSpace, control, escape, installation, limitsOf, page, within } from "./extension-forms.js";
import { testCheckout, whopEvent, whopPayments } from "./site-payments.js";

type Ctx = Context<{ Bindings: Env }>;
type ProjectGate = (c: Ctx, spaceId: string, projectId: string) => Promise<Response | null>;

interface Published { key: string; tenantId: string; spaceId: string; projectId: string; installationId: string; appId: string;
  site: ExtensionSite; products: ExtensionSiteProduct[]; publishedBy: string; publishedAt: string; down?: boolean }
interface Grant { ref: string; status: "active" | "ended" | "refunded"; at: number }
interface Profile { email: string; name?: string }
/** One purchase, in Naelao's own records whoever took the money. */
interface Order { hash: string; productId: string; priceCents: number; billing: "once" | "monthly"; paidAt: number; status: Grant["status"]; changedAt: number }
interface Installed { projectId: string; appId: string; site: ExtensionSite }
/** One add-on's tables: where to call, and which installation to hold open meanwhile. */
interface Target { tenantId: string; spaceId: string; projectId: string; installationId: string; appId: string }
/** The pages plugged into a site. One of each is enough for now. */
type Plugged<K extends keyof ExtensionMemberPages> = Target & { tables: NonNullable<ExtensionMemberPages[K]> };
interface Pages { lessons?: Plugged<"lessons">; chat?: Plugged<"chat">; list?: Plugged<"list">; requests?: Plugged<"requests"> }

const KEY = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const LINK_MINUTES = 30;
const SESSION_DAYS = 30;
const CHAT_SHOWN = 60;
const HTTPS = /^https:\/\/[^\s"'<>]+$/;

const recordPath = (key: string) => `public-sites/${key}.json`;
const dataPath = (tenantId: string, spaceId: string, installationId?: string) =>
  `public-sites-data/${tenantId}/${spaceId}/${installationId ? `${installationId}/` : ""}`;
const of = (site: Published) => dataPath(site.tenantId, site.spaceId, site.installationId);

const configured = (env: Env) => env.EXTENSION_SITES_ENABLED === "true" && Boolean(env.SCRIPTS_R2 && env.PUBLIC_SITES_URL && env.NOTIFICATIONS_WORKER);
const siteUrl = (env: Env, key: string) => `${env.PUBLIC_SITES_URL!.replace(/\/+$/, "")}/s/${key}`;

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
  .map(byte => byte.toString(16).padStart(2, "0")).join("");
const readJson = async <T>(env: Env, path: string): Promise<T | null> => {
  const object = await env.SCRIPTS_R2!.get(path);
  return object ? JSON.parse(await object.text()) as T : null;
};
const writeJson = (env: Env, path: string, value: unknown) => env.SCRIPTS_R2!.put(path, JSON.stringify(value));
async function keysUnder(env: Env, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  for (let cursor: string | undefined; ;) {
    const listed = await env.SCRIPTS_R2!.list({ prefix, ...(cursor ? { cursor } : {}) });
    keys.push(...listed.objects.map(object => object.key));
    if (!listed.truncated) return keys;
    cursor = listed.cursor;
  }
}

/** The installation's site as it is now, or why it may not be shown. */
async function installedSite(env: Env, tenantId: string, spaceId: string, installationId: string): Promise<Installed | { error: string; status: 403 | 404 | 503 }> {
  const response = await installation(env, tenantId, spaceId, installationId);
  if (!response.ok) return { error: "extension_installation_unavailable", status: response.status === 404 ? 404 : 503 };
  const value = await response.json<{ instance?: { instance_id?: string; tenant_id?: string; space_id?: string; project_id?: string | null; instance_key?: string | null; status?: string; scope?: string };
    manifest?: { capabilityRequirements?: string[]; bundle?: { primitives?: Array<{ id: string; kind: string; site?: ExtensionSite }> } };
    release?: { signatureValid?: boolean; dependenciesResolved?: boolean; publisher?: { keyId?: string; revoked?: boolean } } | null }>();
  if (typeof value.release?.publisher?.keyId === "string") {
    const active = await env.PLATFORM_DB.prepare(`SELECT 1 AS active FROM extension_publisher_keys
      WHERE tenant_id=? AND space_id=? AND key_id=? AND status='active'`).bind(tenantId, spaceId, value.release.publisher.keyId).first();
    if (!active) return { error: "extension_publisher_revoked", status: 403 };
  }
  const instance = value.instance;
  if (!instance || instance.instance_id !== installationId || instance.tenant_id !== tenantId || instance.space_id !== spaceId
    || !instance.project_id || instance.status !== "active" || instance.scope !== "PROJECT_BOUND"
    || value.release?.signatureValid !== true || value.release.dependenciesResolved !== true || value.release.publisher?.revoked)
    return { error: "extension_installation_unavailable", status: 403 };
  const part = value.manifest?.capabilityRequirements?.includes("extension.member.site")
    ? value.manifest.bundle?.primitives?.find(item => item.kind === "gadget" && item.site) : undefined;
  if (!part?.site) return { error: "extension_site_not_found", status: 404 };
  const key = instance.instance_key && instance.instance_key !== "default" ? `${instance.instance_key}_` : "";
  const appId = `${key}${part.id}`;
  if (!/^[a-z][a-z0-9_-]{1,63}$/.test(appId)) return { error: "extension_gadget_identity_invalid", status: 404 };
  return { projectId: instance.project_id, appId, site: part.site };
}

type Row = Record<string, unknown>;
/** Calls on one add-on's own tables. `outside` marks a row a member wrote, which a bot reads as data only. */
function tables(env: Env, at: Target, storageMb: number) {
  const actor = gadgetActorId(env.MICRO_APP_DO, { scope: "PROJECT_BOUND", spaceId: at.spaceId, projectId: at.projectId, appId: at.appId });
  const call = async (operation: string, args: Row, outside?: string): Promise<unknown> => {
    const response = await traced(env.MICRO_APP_DO.get(actor)).fetch(await upgradeInternalRequest(new Request("http://micro-app/mcp", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-user-id": "site:member", "x-naelao-installation-id": at.installationId,
        "x-naelao-storage-limit-bytes": String(storageMb * 1024 * 1024), ...(outside ? { "x-naelao-outside-content": outside } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name: `app_${at.appId}_${operation}`, arguments: args } }),
    }), env.PLATFORM_SECRET));
    const body = await response.json<{ error?: unknown; result?: { structuredContent?: unknown } }>();
    if (!response.ok || body.error) throw new Error("site_table_unavailable");
    return body.result?.structuredContent;
  };
  return {
    list: async (table: string, filter: Row = {}, newestFirst = false, limit = 500) =>
      await call("list", { table, filter, limit, ...(newestFirst ? { newest_first: true } : {}) }) as Row[],
    insert: (table: string, record: Row, outside?: string) => call("insert", { table, record }, outside),
    remove: (table: string, id: string | number) => call("delete", { table, id }),
  };
}

/** Runs `work` while the add-on is held open, so removing it cannot pull its tables from under it. */
async function held<T>(env: Env, at: Target, work: (db: ReturnType<typeof tables>) => Promise<T>): Promise<T | Response> {
  const space = await activeSpace(env.PLATFORM_DB, at.tenantId, at.spaceId);
  if (!space) return closed();
  const { tenantId, spaceId, projectId, installationId } = at;
  const claim = { tenantId, spaceId, projectId, installationId, workId: crypto.randomUUID(), workKind: "gadget" as const };
  if ((await extensionRuntimeWork(env, { action: "acquire", ...claim })).acquired !== true) return closed();
  try { return await work(tables(env, at, limitsOf(space.plan_tier).extension_storage_mb)); }
  finally { await extensionRuntimeWork(env, { action: "release", ...claim }); }
}

async function pagesOf(env: Env, site: Published): Promise<Pages> {
  const pages: Pages = {};
  const { tenantId, spaceId, projectId } = site;
  const all = await projectExtensions(env, tenantId, spaceId, projectId);
  const shop = all.find(item => item.installationId === site.installationId)?.extensionId ?? "";
  for (const item of all) {
    if (!item.capabilities.includes("extension.member.pages")) continue;
    if (await sharingIsOff(env, tenantId, spaceId, item.installationId, shop)) continue;
    for (const gadget of item.gadgets) {
      const appId = item.instanceKey !== "default" ? `${item.instanceKey}_${gadget.id}` : gadget.id;
      const at = { tenantId, spaceId, projectId, installationId: item.installationId, appId };
      if (gadget.memberPages?.lessons) pages.lessons ??= { ...at, tables: gadget.memberPages.lessons };
      if (gadget.memberPages?.chat) pages.chat ??= { ...at, tables: gadget.memberPages.chat };
      if (gadget.memberPages?.list) pages.list ??= { ...at, tables: gadget.memberPages.list };
      if (gadget.memberPages?.requests) pages.requests ??= { ...at, tables: gadget.memberPages.requests };
    }
  }
  return pages;
}

// ---- who has paid

const memberPath = (site: Published, hash: string) => `${of(site)}members/${hash}/`;

async function access(env: Env, site: Published, hash: string): Promise<Set<string>> {
  const prefix = memberPath(site, hash);
  const live = new Set<string>();
  for (const key of await keysUnder(env, prefix)) {
    const productId = key.slice(prefix.length);
    const grant = productId !== "profile" ? await readJson<Grant>(env, key) : null;
    // A test purchase opens nothing once test checkout is off.
    if (grant?.status === "active" && (!grant.ref.startsWith("test_") || testCheckout(env))) live.add(productId);
  }
  return live;
}

const memberId = (hash: string) => hash.slice(0, 16);

/** Refreshes the copy of this member's grant the owner's screen and bot can read. A failure here never changes access. */
async function mirror(env: Env, site: Published, hash: string, productId: string, status: string): Promise<void> {
  try {
    const profile = await readJson<Profile>(env, `${memberPath(site, hash)}profile`);
    await held(env, site, async db => {
      const id = `${memberId(hash)}:${productId}`;
      await db.remove(site.site.tables.members, id);
      await db.insert(site.site.tables.members, { id, email: profile?.email ?? "", product_id: productId, status }, "site_member");
    });
  } catch (error) { console.error("[sites] member copy failed", errorLabel(error)); }
}

/** Applies one payment fact. An event older than what is known, or anything after a refund, changes nothing. */
async function setGrant(env: Env, site: Published, hash: string, productId: string, grant: Grant): Promise<boolean> {
  const path = `${memberPath(site, hash)}${productId}`;
  const before = await readJson<Grant>(env, path);
  if (before && before.ref === grant.ref && (before.status === "refunded" || before.at > grant.at
    || before.status === grant.status && before.at === grant.at)) return false;
  // A different, older purchase ending must not close a newer one.
  if (before && before.ref !== grant.ref && grant.status !== "active") return false;
  await writeJson(env, path, grant);
  const order = `${of(site)}orders/${grant.ref}`;
  const known = await readJson<Order>(env, order);
  const product = site.products.find(item => item.id === productId);
  await writeJson(env, order, { ...(known ?? { hash, productId, priceCents: grant.ref.startsWith("owner_") ? 0 : product?.priceCents ?? 0, billing: product?.billing ?? "once", paidAt: grant.at }),
    status: grant.status, changedAt: grant.at } satisfies Order);
  await mirror(env, site, hash, productId, grant.status);
  return true;
}

async function rememberBuyer(env: Env, site: Published, email: string): Promise<string> {
  const hash = await sha256(email);
  const path = `${memberPath(site, hash)}profile`;
  if (!await readJson<Profile>(env, path)) await writeJson(env, path, { email });
  return hash;
}

// ---- links and sessions

const macKey = (env: Env) => deriveSubkey(env.PLATFORM_SECRET, "page_client");
const b64 = (text: string) => btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
async function issue(env: Env, purpose: "enter" | "session", key: string, hash: string, seconds: number): Promise<string> {
  const body = b64(JSON.stringify([purpose, key, hash, Math.floor(Date.now() / 1000) + seconds]));
  return `${body}.${await signHmac(`site-v1.${body}`, await macKey(env))}`;
}
async function redeem(env: Env, purpose: "enter" | "session", key: string, token: string): Promise<string | null> {
  const [body, signature] = token.split(".");
  if (!body || !signature || token.length > 600 || !await verifyHmac(`site-v1.${body}`, signature, await macKey(env))) return null;
  try {
    const [kind, site, hash, expires] = JSON.parse(atob(body.replaceAll("-", "+").replaceAll("_", "/"))) as [string, string, string, number];
    return kind === purpose && site === key && HASH.test(hash) && expires > Date.now() / 1000 ? hash : null;
  } catch { return null; }
}
const cookieName = "naelao_member";
const readCookie = (c: Ctx) => new RegExp(`(?:^|;\\s*)${cookieName}=([^;]+)`).exec(c.req.header("cookie") ?? "")?.[1] ?? "";
const cookie = (key: string, value: string, seconds: number) => `${cookieName}=${value}; Path=/s/${key}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

async function sendLink(env: Env, site: Published, spaceName: string, email: string, hash: string): Promise<void> {
  const link = `${siteUrl(env, site.key)}/enter?t=${await issue(env, "enter", site.key, hash, LINK_MINUTES * 60)}`;
  const response = await traced(env.NOTIFICATIONS_WORKER!).fetch(new Request("http://notifications-worker/internal/notify", {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": site.tenantId },
    body: JSON.stringify({ channel: "email", space_id: site.spaceId, to: email, notification_id: `site-link-${crypto.randomUUID()}`,
      subject: `${testCheckout(env) ? "[Test] " : ""}Your sign-in link for ${site.site.title}`,
      body: `Open your page: ${link}\n\nThe link works for ${LINK_MINUTES} minutes. ${site.site.title} is run by ${spaceName}, using Naelao. If you did not ask for it, ignore this email.` }),
  }));
  if (!response.ok) console.error("[sites] sign-in email not sent", response.status);
  else await response.arrayBuffer();
}

// ---- payments

const account = (env: Env, tenantId: string, spaceId: string) => readJson<{ accountId: string }>(env, `${dataPath(tenantId, spaceId)}account`);

/** Whether this Space can be paid, and how. */
async function checkoutMode(env: Env, tenantId: string, spaceId: string): Promise<"test" | "whop" | "none"> {
  if (testCheckout(env)) return "test";
  return whopPayments(env) && await account(env, tenantId, spaceId) ? "whop" : "none";
}

// ---- pages

const money = (cents: number, billing: string) => `$${(cents / 100).toFixed(2)}${billing === "monthly" ? " a month" : ""}`;
const text = (value: unknown) => escape(String(value ?? ""));
const paragraphs = (value: unknown) => String(value ?? "").split(/\n{2,}/).filter(part => part.trim())
  .map(part => `<p style="white-space:pre-wrap">${escape(part)}</p>`).join("");
const WHOP_TARGETS = " https://whop.com https://sandbox.whop.com";
const show = (title: string, body: string, status = 200) => page(title, `<style>.card{border:1px solid #8884;border-radius:12px;padding:1rem;margin:1rem 0}h2{font-size:1.1rem;margin:0}h3{font-size:1rem}.buy{display:block;text-align:center;border:1px solid #8888;border-radius:8px;padding:.6rem;text-decoration:none;font-weight:600}a{color:inherit}nav{display:flex;gap:1rem;font-size:.9rem;margin-bottom:1rem}
progress{width:100%}.who{font-weight:600}li{margin:.4rem 0}</style>${body}`, status, WHOP_TARGETS);
const note = (title: string, message: string, status = 200, link = "") => show(title, `<h1>${escape(title)}</h1><p>${escape(message)}</p>${link}`, status);
const closed = () => note("Page not available", "This page is closed or the address is wrong.", 404);
const footer = (spaceName: string) => `<p class="small">Run by ${escape(spaceName)}, using Naelao. Never enter a password or card number on this page.</p>`;
const to = (location: string, headers: Record<string, string> = {}) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store", ...headers } });
const emailField = `<label for="email">Your email</label><input id="email" name="email" type="email" maxlength="200" required autocomplete="email">`;

/** Said on every page a buyer meets before paying, so a test shop cannot pass for a real one. */
const TEST_BANNER = `<p class="card" role="note"><strong>Test shop.</strong> No real money is taken and nothing here is really for sale.</p>`;

function landing(site: Published, spaceName: string, test: boolean): Response {
  const base = `/s/${site.key}`;
  return show(site.site.title, `${test ? TEST_BANNER : ""}<nav><a href="${base}/signin">Members: sign in</a></nav><h1>${text(site.site.title)}</h1>${paragraphs(site.site.intro)}
${site.products.map(product => `<div class="card"><h2>${text(product.name)}</h2>${paragraphs(product.description)}<p><strong>${money(product.priceCents, product.billing)}</strong></p>
<a class="buy" href="${base}/buy/${product.id}">Buy</a></div>`).join("") || "<p>Nothing is on sale yet.</p>"}${footer(spaceName)}`);
}

function checkoutPage(site: Published, product: ExtensionSiteProduct, spaceName: string, mode: "test" | "whop" | "none"): Response {
  const pay = mode === "none" ? "<p>Payments are not set up yet.</p>"
    : `<form method="post" action="/s/${site.key}/buy/${product.id}">${emailField}<button type="submit">Continue to payment</button></form>`;
  return show(`Buy ${product.name}`, `${mode === "test" ? TEST_BANNER : ""}<nav><a href="/s/${site.key}">Back</a></nav><h1>${text(product.name)}</h1>${paragraphs(product.description)}
<div class="card"><p><strong>${money(product.priceCents, product.billing)}</strong></p><p>${product.billing === "monthly" ? "Charged every 30 days until you cancel." : "Paid once."} Sold by ${escape(spaceName)}.</p></div>${pay}${footer(spaceName)}`);
}

// ---- owner side

/** Who published, took down or ended what. No buyer's address is written. */
const writeSiteAuditEvent = (c: Ctx, tenantId: string, installationId: string, action: string, detail: Record<string, unknown> = {}) =>
  writeAudit(c.env.PLATFORM_DB, { tenantId, eventType: "member_site_changed", actorId: c.req.header("x-naelao-user-id") || "unknown",
    resourceType: "extension_site", resourceId: installationId, action, metadata: detail });

/** Claims the signed provider's stable event identity in Billing's shared receipt ledger. */
function paymentWebhookReceipt(env: Env, event: { eventId: string; type: string }) {
  const provider = "whop";
  const eventType = `extension_site.${event.type}`;
  return {
    claim: async () => {
      const inserted = await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO processed_webhook_events (provider,event_id,event_type)
        VALUES (?,?,?)`).bind(provider, event.eventId, eventType).run();
      if ((inserted.meta?.changes ?? 0) > 0) return true;
      const prior = await env.PLATFORM_DB.prepare(`SELECT event_type FROM processed_webhook_events WHERE provider=? AND event_id=?`)
        .bind(provider, event.eventId).first<{ event_type: string }>();
      if (prior?.event_type !== eventType) throw new Error("payment_event_id_conflict");
      return false;
    },
    failed: () => env.PLATFORM_DB.prepare(`DELETE FROM processed_webhook_events WHERE provider=? AND event_id=? AND event_type=?`)
      .bind(provider, event.eventId, eventType).run(),
  };
}

const notHere = (c: Ctx) => c.json({ error_code: "extension_member_sites_unavailable" }, 404);

/** The product rows as the owner would publish them now. */
async function productsNow(env: Env, at: Target, table: string) {
  return extensionSiteProducts(await tables(env, at, 1).list(table, {}, false, 100));
}

function registerOwnerRoutes(app: Hono<{ Bindings: Env }>, manageable: ProjectGate): void {
  const base = "/spaces/:spaceId/projects/:projectId/extensions/:installationId/site";
  for (const path of [base, `${base}/preview`, `${base}/payments`, `${base}/members/add`, `${base}/members/remove`]) {
    app.use(path, requireInternalHmac(c => (c as unknown as Ctx).env.PLATFORM_SECRET ?? ""));
    app.use(path, requireSpaceMembership({ GET: "admin", POST: "admin", DELETE: "admin" }));
  }
  const open = async (c: Ctx) => {
    if (c.env.EXTENSION_SITES_ENABLED !== "true" || !c.env.SCRIPTS_R2) return notHere(c);
    const spaceId = c.req.param("spaceId") ?? "", projectId = c.req.param("projectId") ?? "", installationId = c.req.param("installationId") ?? "";
    const denied = await manageable(c, spaceId, projectId);
    if (denied) return denied;
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const space = tenantId && /^[A-Za-z0-9._:-]{1,160}$/.test(installationId) ? await activeSpace(c.env.PLATFORM_DB, tenantId, spaceId) : null;
    if (!space) return c.json({ error_code: "space_not_found" }, 404);
    const installed = await installedSite(c.env, tenantId, spaceId, installationId);
    if ("error" in installed) return c.json({ error_code: installed.error }, installed.status);
    if (installed.projectId !== projectId) return c.json({ error_code: "extension_installation_unavailable" }, 404);
    const key = await (await c.env.SCRIPTS_R2.get(`${dataPath(tenantId, spaceId, installationId)}site`))?.text();
    const live = key ? await readJson<Published>(c.env, recordPath(key)) : null;
    return { tenantId, spaceId, installationId, installed, space, live };
  };

  app.get(base, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId, installed, live } = here;
    const now = await productsNow(c.env, { tenantId, spaceId, installationId, projectId: installed.projectId, appId: installed.appId }, installed.site.tables.products);
    const prefix = `${dataPath(tenantId, spaceId, installationId)}members/`;
    const emails = new Map<string, Profile>(), members: Array<{ id: string; email: string; product_id: string; status: string }> = [];
    const keys = (await keysUnder(c.env, prefix)).slice(0, 1000);
    for (const key of keys) {
      const [hash = "", productId = ""] = key.slice(prefix.length).split("/");
      if (productId === "profile") continue;
      const grant = await readJson<Grant>(c.env, key);
      if (!grant) continue;
      if (!emails.has(hash)) emails.set(hash, await readJson<Profile>(c.env, `${prefix}${hash}/profile`) ?? { email: "" });
      members.push({ id: hash, email: emails.get(hash)!.email, product_id: productId, status: grant.status });
    }
    c.header("cache-control", "no-store");
    const shown = live && !live.down ? live : null;
    return c.json({ title: (live ?? { site: installed.site }).site.title, intro: (live ?? { site: installed.site }).site.intro ?? "", ready: configured(c.env), checkout: await checkoutMode(c.env, tenantId, spaceId),
      url: shown ? siteUrl(c.env, shown.key) : null,
      ...("problem" in now ? { products: [], problem: now.problem } : { products: now.products }),
      changed: Boolean(shown) && (!("products" in now) || JSON.stringify([shown!.site.tables, shown!.products]) !== JSON.stringify([installed.site.tables, now.products])),
      members });
  });

  app.post(base, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId, installed, space, live } = here;
    if (!configured(c.env)) return c.json({ error_code: "member_sites_not_set_up" }, 503);
    const at = { tenantId, spaceId, installationId, projectId: installed.projectId, appId: installed.appId };
    const now = await productsNow(c.env, at, installed.site.tables.products);
    if ("problem" in now) return c.json({ error_code: "extension_site_product_invalid", message: `Check ${now.problem}: it needs a name, a price from $1 to $10,000 and "once" or "monthly".` }, 400);
    if (!now.products.length) return c.json({ error_code: "extension_site_no_products", message: "Add a product first." }, 400);
    const body = await c.req.json<{ products?: unknown; title?: unknown; intro?: unknown }>().catch(() => ({} as { products?: unknown; title?: unknown; intro?: unknown }));
    const site: ExtensionSite = { ...installed.site, ...(typeof body.title === "string" ? { title: body.title.trim() } : {}),
      ...(typeof body.intro === "string" && body.intro.trim() ? { intro: body.intro.trim() } : {}) };
    // The introduction may have paragraphs; the title is one line.
    if (extensionSiteProblem({ ...site, ...(site.intro ? { intro: site.intro.replace(/[\r\n]+/g, " ") } : {}) }))
      return c.json({ error_code: "extension_site_words_invalid", message: "Give the website a title of up to 80 letters and an introduction of up to 600." }, 400);
    // The person approved the prices they were shown.
    if (JSON.stringify(body.products) !== JSON.stringify(now.products)) return c.json({ error_code: "extension_site_changed", message: "The products changed. Look again before publishing." }, 409);
    if (!live || live.down) {
      const limit = limitsOf(space.plan_tier).member_sites;
      let count = 0;
      for (const path of await keysUnder(c.env, dataPath(tenantId, spaceId))) if (path.endsWith("/site")) {
        const other = await readJson<Published>(c.env, recordPath(await (await c.env.SCRIPTS_R2!.get(path))!.text()));
        if (other && !other.down) count++;
      }
      if (count >= limit) return c.json({ error_code: "plan_limit_reached", message: `Your plan allows ${limit} published ${limit === 1 ? "site" : "sites"}.` }, 402);
    }
    const key = live?.key ?? crypto.randomUUID().replaceAll("-", "");
    await writeJson(c.env, recordPath(key), { key, ...at, site, products: now.products,
      publishedBy: c.req.header("x-naelao-user-id") ?? "", publishedAt: new Date().toISOString() } satisfies Published);
    await c.env.SCRIPTS_R2!.put(`${dataPath(tenantId, spaceId, installationId)}site`, key);
    await writeSiteAuditEvent(c, tenantId, installationId, "published", { products: now.products.map(item => ({ id: item.id, priceCents: item.priceCents, billing: item.billing })) });
    return c.json({ url: siteUrl(c.env, key) }, 201);
  });

  // Taking it down keeps who has paid, so publishing again lets them back in.
  app.delete(base, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    if (here.live) {
      await writeJson(c.env, recordPath(here.live.key), { ...here.live, down: true });
      await writeSiteAuditEvent(c, here.tenantId, here.installationId, "taken_down");
    }
    return c.json({ removed: Boolean(here.live) });
  });

  /** The checkout page a buyer would see for the products as they are now, before anything is published. */
  app.get(`${base}/preview`, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, installationId, installed, space } = here;
    const now = await productsNow(c.env, { tenantId, spaceId, installationId, projectId: installed.projectId, appId: installed.appId }, installed.site.tables.products);
    const product = "products" in now ? now.products.find(item => item.id === c.req.query("product")) ?? now.products[0] : undefined;
    if (!product) return c.json({ error_code: "extension_site_no_products" }, 404);
    const draft = { key: "0".repeat(32), site: installed.site } as Published;
    return c.json({ html: await checkoutPage(draft, product, space.name, await checkoutMode(c.env, tenantId, spaceId)).text() });
  });

  /** Gives a customer access without a payment here, for a business that is paid another way. Nothing is emailed:
   * the customer asks for their own sign-in link on the site. */
  app.post(`${base}/members/add`, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const body = await c.req.json<{ email?: unknown; product_id?: unknown }>().catch(() => ({} as { email?: unknown; product_id?: unknown }));
    const email = emailOf(String(body.email ?? ""));
    if (!here.live || here.live.down) return c.json({ error_code: "extension_site_not_published", message: "Publish the website first." }, 409);
    const product = here.live.products.find(item => item.id === body.product_id);
    if (!email || !product) return c.json({ error_code: "extension_site_member_invalid", message: "Write an email address and choose what they get." }, 400);
    if (!await within(c.env.PLATFORM_DB, here.spaceId, `site-add:${here.live.key}`, 500, 86400)) return c.json({ error_code: "rate_limited", message: "That is enough for one day." }, 429);
    const hash = await rememberBuyer(c.env, here.live, email);
    // Someone who is already in keeps the grant their payment made.
    if (!(await access(c.env, here.live, hash)).has(product.id)) {
      await setGrant(c.env, here.live, hash, product.id, { ref: `owner_${crypto.randomUUID()}`, status: "active", at: Date.now() });
      await writeSiteAuditEvent(c, here.tenantId, here.installationId, "member_added", { member: memberId(hash), product: product.id });
    }
    return c.json({ added: true }, 201);
  });

  app.post(`${base}/members/remove`, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const body = await c.req.json<{ member?: unknown; product_id?: unknown }>().catch(() => ({} as { member?: unknown; product_id?: unknown }));
    const hash = String(body.member ?? ""), productId = String(body.product_id ?? "");
    if (!here.live || !HASH.test(hash) || !/^[A-Za-z0-9_-]{1,64}$/.test(productId)) return c.json({ error_code: "extension_site_member_not_found" }, 404);
    const grant = await readJson<Grant>(c.env, `${memberPath(here.live, hash)}${productId}`);
    if (!grant) return c.json({ error_code: "extension_site_member_not_found" }, 404);
    await setGrant(c.env, here.live, hash, productId, { ref: grant.ref, status: "ended", at: Date.now() });
    await writeSiteAuditEvent(c, here.tenantId, here.installationId, "member_access_removed", { member: memberId(hash), product: productId });
    return c.json({ removed: true });
  });

  /** Opens the seller's identity checks, making this Space's seller account first if needed. */
  app.post(`${base}/payments`, async c => {
    const here = await open(c);
    if (here instanceof Response) return here;
    const { tenantId, spaceId, space } = here, payments = whopPayments(c.env);
    if (!payments || !c.env.PRODUCT_SHELL_URL) return c.json({ error_code: "site_payments_not_set_up" }, 503);
    try {
      let seller = await account(c.env, tenantId, spaceId);
      if (!seller) {
        seller = await payments.createSeller({ title: space.name, spaceId });
        await writeJson(c.env, `${dataPath(tenantId, spaceId)}account`, seller);
      }
      await writeSiteAuditEvent(c, tenantId, here.installationId, "seller_checks_opened");
      return c.json({ url: await payments.sellerChecksUrl(seller.accountId, c.env.PRODUCT_SHELL_URL) });
    } catch (error) {
      console.error("[sites] seller checks failed", errorLabel(error));
      return c.json({ error_code: "site_payments_unavailable" }, 502);
    }
  });
}

// ---- visitor side

async function openSite(env: Env, key: string): Promise<{ site: Published; spaceName: string } | null> {
  if (!configured(env) || !KEY.test(key)) return null;
  const site = await readJson<Published>(env, recordPath(key));
  if (!site || site.down) return null;
  const space = await activeSpace(env.PLATFORM_DB, site.tenantId, site.spaceId);
  if (!space) return null;
  const installed = await installedSite(env, site.tenantId, site.spaceId, site.installationId);
  if ("error" in installed || installed.projectId !== site.projectId || installed.appId !== site.appId
    || JSON.stringify(installed.site.tables) !== JSON.stringify(site.site.tables)) return null;
  return { site, spaceName: space.name };
}

const visitorBucket = async (env: Env, key: string, ip: string) => signHmac(JSON.stringify(["site-visitor-v1", key, ip]), await macKey(env));

/** A form posted from the site's own pages, within a size limit, and not too often from one address. */
async function posted(c: Ctx, site: Published, what: string, perHour: number): Promise<URLSearchParams | Response> {
  if (c.req.header("origin") !== new URL(c.env.PUBLIC_SITES_URL!).origin) return note("Not sent", "This came from another site.", 403);
  const ip = c.req.header("cf-connecting-ip")?.trim().slice(0, 128);
  if (!ip) return note("Not sent", "Something went wrong.", 503);
  if (!await within(c.env.PLATFORM_DB, site.spaceId, `site-${what}:${await visitorBucket(c.env, site.key, ip)}`, perHour, 3600))
    return note("Not sent", "Too many tries. Wait an hour.", 429);
  if (!c.req.header("content-type")?.startsWith("application/x-www-form-urlencoded")) return note("Not sent", "Something went wrong.", 415);
  try { return new URLSearchParams(new TextDecoder().decode(await readBoundedRequestBytes(c.req.raw, 32 * 1024))); }
  catch { return note("Not sent", "That is too much text.", 413); }
}
const emailOf = (value: string | null) => {
  const email = (value ?? "").trim().toLowerCase();
  return email.length <= 200 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? email : null;
};
/** No more than a few sign-in emails to one address, or a site's daily share, however they are asked for. */
const mayEmail = async (env: Env, site: Published, hash: string) =>
  await within(env.PLATFORM_DB, site.spaceId, `site-mail:${site.key}:${hash}`, 5, 3600)
  && await within(env.PLATFORM_DB, site.spaceId, `site-mail-day:${site.key}`, 200, 86400);

function registerVisitorRoutes(app: Hono<{ Bindings: Env }>): void {
  const root = "/public-sites/:key";
  const param = (c: Ctx, name: string) => c.req.param(name) ?? "";

  app.get(root, async c => {
    const open = await openSite(c.env, param(c, "key"));
    return open ? landing(open.site, open.spaceName, testCheckout(c.env)) : closed();
  });

  app.get(`${root}/buy/:product`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    const product = open?.site.products.find(item => item.id === param(c, "product"));
    if (!open || !product) return closed();
    return checkoutPage(open.site, product, open.spaceName, await checkoutMode(c.env, open.site.tenantId, open.site.spaceId));
  });

  app.post(`${root}/buy/:product`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    const product = open?.site.products.find(item => item.id === param(c, "product"));
    if (!open || !product) return closed();
    const { site, spaceName } = open;
    const sent = await posted(c, site, "buy", 20);
    if (sent instanceof Response) return sent;
    const email = emailOf(sent.get("email"));
    if (!email) return note("Not sent", "Check your email address.", 400);
    const mode = await checkoutMode(c.env, site.tenantId, site.spaceId);
    if (mode === "test") return show("Test checkout", `${TEST_BANNER}<h1>Test checkout</h1><p>This stands in for the real payment page.</p>
<div class="card"><p>${text(product.name)}</p><p><strong>${money(product.priceCents, product.billing)}</strong></p><p>${escape(email)}</p></div>
<form method="post" action="/s/${site.key}/test-pay/${product.id}"><input type="hidden" name="email" value="${escape(email)}"><button type="submit">Pay (test)</button></form>${footer(spaceName)}`);
    const payments = whopPayments(c.env);
    if (mode !== "whop" || !payments) return note("Not available", "Payments are not set up yet.", 503);
    const buyer = await rememberBuyer(c.env, site, email);
    try {
      const seller = (await account(c.env, site.tenantId, site.spaceId))!;
      return to(await payments.checkoutUrl({ accountId: seller.accountId, product, returnUrl: `${siteUrl(c.env, site.key)}/thanks`,
        metadata: { naelao_site: site.key, naelao_product: product.id, naelao_buyer: buyer } }));
    } catch (error) {
      console.error("[sites] checkout failed", errorLabel(error));
      return note("Not available", "Payment could not start. Try again later.", 502);
    }
  });

  app.post(`${root}/test-pay/:product`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    const product = open?.site.products.find(item => item.id === param(c, "product"));
    if (!open || !product || !testCheckout(c.env)) return closed();
    const sent = await posted(c, open.site, "pay", 10);
    if (sent instanceof Response) return sent;
    const email = emailOf(sent.get("email"));
    if (!email) return note("Not sent", "Check your email address.", 400);
    const hash = await rememberBuyer(c.env, open.site, email);
    await setGrant(c.env, open.site, hash, product.id, { ref: `test_${crypto.randomUUID()}`, status: "active", at: Date.now() });
    if (await mayEmail(c.env, open.site, hash)) await sendLink(c.env, open.site, open.spaceName, email, hash);
    return to(`/s/${open.site.key}/thanks`);
  });

  app.get(`${root}/thanks`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    return open ? note("Thank you", "We emailed you a link to sign in. It can take a minute.", 200,
      `<p><a href="/s/${open.site.key}/signin">Send the link again</a></p>`) : closed();
  });

  app.get(`${root}/signin`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    if (!open) return closed();
    return show("Sign in", `<nav><a href="/s/${open.site.key}">Back</a></nav><h1>Sign in</h1><p>Enter the email you paid with.</p>
<form method="post" action="/s/${open.site.key}/signin">${emailField}<button type="submit">Email me a link</button></form>${footer(open.spaceName)}`);
  });

  app.post(`${root}/signin`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    if (!open) return closed();
    const sent = await posted(c, open.site, "signin", 10);
    if (sent instanceof Response) return sent;
    const email = emailOf(sent.get("email"));
    if (!email) return note("Not sent", "Check your email address.", 400);
    const hash = await sha256(email);
    // The same answer whether or not the address has paid.
    if ((await access(c.env, open.site, hash)).size && await mayEmail(c.env, open.site, hash)) await sendLink(c.env, open.site, open.spaceName, email, hash);
    return note("Check your email", "If that address has access, a sign-in link is on its way.");
  });

  // Opening the link changes nothing, so a mail scanner that follows it cannot use it up.
  app.get(`${root}/enter`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    if (!open) return closed();
    const token = c.req.query("t") ?? "";
    if (!await redeem(c.env, "enter", open.site.key, token)) return note("Link expired", "Ask for a new link.", 403, `<p><a href="/s/${open.site.key}/signin">Sign in</a></p>`);
    return show("Sign in", `<h1>${text(open.site.site.title)}</h1><form method="post" action="/s/${open.site.key}/enter"><input type="hidden" name="t" value="${escape(token)}"><button type="submit">Open my courses</button></form>`);
  });

  app.post(`${root}/enter`, async c => {
    const open = await openSite(c.env, param(c, "key"));
    if (!open) return closed();
    const sent = await posted(c, open.site, "enter", 30);
    if (sent instanceof Response) return sent;
    const hash = await redeem(c.env, "enter", open.site.key, sent.get("t") ?? "");
    if (!hash) return note("Link expired", "Ask for a new link.", 403, `<p><a href="/s/${open.site.key}/signin">Sign in</a></p>`);
    const seconds = SESSION_DAYS * 86400;
    return to(`/s/${open.site.key}/learn`, { "set-cookie": cookie(open.site.key, await issue(c.env, "session", open.site.key, hash, seconds), seconds) });
  });

  app.post(`${root}/signout`, async c => {
    const key = param(c, "key");
    if (!KEY.test(key)) return closed();
    return to(`/s/${key}`, { "set-cookie": cookie(key, "", 0) });
  });

  /** A signed-in member who has paid for something now. Access is read on every request, so it ends at once. */
  const member = async (c: Ctx) => {
    const open = await openSite(c.env, param(c, "key"));
    if (!open) return closed();
    const hash = await redeem(c.env, "session", open.site.key, readCookie(c));
    if (!hash) return to(`/s/${open.site.key}/signin`);
    const has = await access(c.env, open.site, hash);
    if (!has.size) return note("No access", "This membership has ended.", 403, `<p><a href="/s/${open.site.key}">See what is on sale</a></p>`);
    return { ...open, hash, has, name: (id: string) => open.site.products.find(item => item.id === id)?.name ?? "Course" };
  };
  const nav = (key: string) => `<nav><a href="/s/${key}/learn">My page</a><form method="post" action="/s/${key}/signout" style="margin-left:auto"><button type="submit" style="width:auto;margin:0;padding:.25rem .75rem">Sign out</button></form></nav>`;
  const ordered = (rows: Row[]) => rows.sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0) || Number(a.id ?? 0) - Number(b.id ?? 0));

  app.get(`${root}/learn`, async c => {
    const here = await member(c);
    if (here instanceof Response) return here;
    const { site, hash, has } = here, { lessons: source, chat, list, requests } = await pagesOf(c.env, site);
    const body = new Map<string, string>();
    if (source) {
      const refused = await held(c.env, source, async db => {
        const done = new Set((await db.list(source.tables.progress, { member: memberId(hash) })).map(row => String(row.lesson_id)));
        for (const productId of has) {
          const lessons = ordered(await db.list(source.tables.lessons, { product_id: productId }));
          if (!lessons.length) continue;
          const finished = lessons.filter(row => done.has(String(row.id))).length;
          let section = "";
          body.set(productId, `<progress max="${lessons.length}" value="${finished}" aria-label="Progress"></progress><p>${finished} of ${lessons.length} lessons done</p>${lessons.map(row => {
            const heading = String(row.section ?? "") !== section ? `<h3>${text(section = String(row.section ?? ""))}</h3>` : "";
            return `${heading}<p>${done.has(String(row.id)) ? "✓ " : ""}<a href="/s/${site.key}/lesson/${Number(row.id)}">${text(row.title)}</a></p>`;
          }).join("")}`);
        }
      });
      if (refused) return refused;
    }
    let shown = "";
    if (list) {
      const email = (await readJson<Profile>(c.env, `${memberPath(site, hash)}profile`))?.email ?? "";
      const refused = await held(c.env, list, async db => {
        // Two reads, so another customer's rows are never fetched and cannot crowd out this one's.
        const rows = [...await db.list(list.tables.items, { email: "" }, true, 100), ...(email ? await db.list(list.tables.items, { email }, true, 200) : [])]
          .filter(row => !row.product_id || has.has(String(row.product_id))).sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0));
        shown = rows.map(row => `<div class="card"><h3>${text(row.title)}</h3>${paragraphs(row.body)}${HTTPS.test(String(row.link ?? ""))
          ? `<p><a href="${escape(String(row.link))}" target="_blank" rel="noreferrer noopener">Open</a></p>` : ""}</div>`).join("");
      });
      if (refused) return refused;
      shown = `<h2>${text(list.tables.title)}</h2>${shown || "<p>Nothing here yet.</p>"}`;
    }
    const cards = [...has].map(productId => `<div class="card"><h2>${text(here.name(productId))}</h2>${body.get(productId) ?? ""}${
      chat ? `<p><a href="/s/${site.key}/chat/${escape(productId)}">Members' chat</a></p>` : ""}</div>`);
    return show(site.site.title, `${nav(site.key)}<h1>${text(site.site.title)}</h1>${cards.join("")}${
      requests ? `<p><a class="buy" href="/s/${site.key}/requests">${text(requests.tables.title)}</a></p>` : ""}${shown}${footer(here.spaceName)}`);
  });

  app.get(`${root}/requests`, async c => {
    const here = await member(c);
    if (here instanceof Response) return here;
    const { site, hash } = here, { requests: source } = await pagesOf(c.env, site);
    const email = (await readJson<Profile>(c.env, `${memberPath(site, hash)}profile`))?.email;
    if (!source || !email) return closed();
    const { title, fields } = source.tables;
    return held(c.env, source, async db => {
      const rows = await db.list(source.tables.requests, { email }, true, 30);
      const sent = rows.map(row => `<div class="card">${fields.filter(field => String(row[field.name] ?? "") !== "").map(field =>
        `<p style="white-space:pre-wrap"><span class="who">${text(field.label)}:</span> ${text(field.type === "yes_no" ? (Number(row[field.name]) ? "Yes" : "No") : row[field.name])}</p>`).join("")}
<p><strong>${text(row.status || "new")}</strong></p>${paragraphs(row.reply)}</div>`).join("");
      return show(title, `${nav(site.key)}<h1>${text(title)}</h1><form method="post" action="/s/${site.key}/requests">${fields.map(control).join("")}<button type="submit">Send</button></form>
${sent ? `<h2>What you sent</h2>${sent}` : ""}${footer(here.spaceName)}`);
    });
  });

  app.post(`${root}/requests`, async c => {
    const here = await member(c);
    if (here instanceof Response) return here;
    const { site, hash } = here, { requests: source } = await pagesOf(c.env, site);
    const email = (await readJson<Profile>(c.env, `${memberPath(site, hash)}profile`))?.email;
    if (!source || !email) return closed();
    const sent = await posted(c, site, "request", 20);
    if (sent instanceof Response) return sent;
    const answer = extensionFormRecord({ id: "request", title: source.tables.title, table: source.tables.requests, fields: source.tables.fields }, name => sent.get(name));
    if ("field" in answer) return note("Not sent", `Check "${source.tables.fields.find(field => field.name === answer.field)?.label}".`, 400);
    if (!Object.keys(answer.record).length) return note("Not sent", "Fill in at least one field.", 400);
    if (!await within(c.env.PLATFORM_DB, site.spaceId, `site-request-day:${site.key}:${hash}`, 20, 86400)) return note("Not sent", "That is enough for one day.", 429);
    const row = Object.fromEntries(Object.entries(answer.record).map(([name, value]) => [name, typeof value === "boolean" ? Number(value) : value]));
    return held(c.env, source, async db => {
      // The address is the signed-in member's, never something they typed.
      await db.insert(source.tables.requests, { ...row, email, status: "new", reply: "" }, "site_member");
      return to(`/s/${site.key}/requests`);
    });
  });

  /** One lesson the member may read, with the ones around it. */
  const lessonOf = async (db: ReturnType<typeof tables>, table: string, has: Set<string>, id: string) => {
    if (!/^\d{1,12}$/.test(id)) return null;
    const row = (await db.list(table, { id: Number(id) }, false, 1))[0];
    return row && has.has(String(row.product_id)) ? row : null;
  };

  app.get(`${root}/lesson/:lesson`, async c => {
    const here = await member(c);
    if (here instanceof Response) return here;
    const { site, hash, has } = here, { lessons: source } = await pagesOf(c.env, site);
    if (!source) return closed();
    return held(c.env, source, async db => {
      const row = await lessonOf(db, source.tables.lessons, has, param(c, "lesson"));
      if (!row) return closed();
      const lessons = ordered(await db.list(source.tables.lessons, { product_id: row.product_id }));
      const next = lessons[lessons.findIndex(item => item.id === row.id) + 1];
      const done = (await db.list(source.tables.progress, { id: `${memberId(hash)}:${Number(row.id)}` }, false, 1)).length > 0;
      const video = HTTPS.test(String(row.video_url ?? "")) ? `<p><a href="${escape(String(row.video_url))}" target="_blank" rel="noreferrer noopener">Watch the video</a></p>` : "";
      return show(String(row.title ?? "Lesson"), `${nav(site.key)}<h1>${text(row.title)}</h1>${video}${paragraphs(row.body)}
<form method="post" action="/s/${site.key}/lesson/${Number(row.id)}"><input type="hidden" name="done" value="${done ? "" : "yes"}"><button type="submit">${done ? "Mark as not done" : "Mark as done"}</button></form>
${next ? `<p><a href="/s/${site.key}/lesson/${Number(next.id)}">Next: ${text(next.title)}</a></p>` : ""}`);
    });
  });

  app.post(`${root}/lesson/:lesson`, async c => {
    const here = await member(c);
    if (here instanceof Response) return here;
    const { site, hash, has } = here, { lessons: source } = await pagesOf(c.env, site);
    if (!source) return closed();
    const sent = await posted(c, site, "progress", 300);
    if (sent instanceof Response) return sent;
    return held(c.env, source, async db => {
      const row = await lessonOf(db, source.tables.lessons, has, param(c, "lesson"));
      if (!row) return closed();
      const id = `${memberId(hash)}:${Number(row.id)}`;
      await db.remove(source.tables.progress, id);
      if (sent.get("done") === "yes") await db.insert(source.tables.progress, { id, member: memberId(hash), lesson_id: Number(row.id) }, "site_member");
      return to(`/s/${site.key}/lesson/${Number(row.id)}`);
    });
  });

  app.get(`${root}/chat/:product`, async c => {
    const here = await member(c);
    if (here instanceof Response) return here;
    const { site, hash, has } = here, productId = param(c, "product"), { chat: source } = await pagesOf(c.env, site);
    if (!has.has(productId) || !source) return closed();
    const profile = await readJson<Profile>(c.env, `${memberPath(site, hash)}profile`);
    return held(c.env, source, async db => {
      const rows = (await db.list(source.tables.chat, { product_id: productId }, true, CHAT_SHOWN)).reverse();
      // A row the owner or their bot wrote has no outside mark; members cannot remove it.
      return show("Members' chat", `${nav(site.key)}<h1>${text(here.name(productId))}: chat</h1>
${rows.map(row => `<div class="card"><span class="who">${text(row.author || "Member")}${row.outside_content || row.author === "Team" ? "" : " · Team"}</span>${paragraphs(row.body)}</div>`).join("") || "<p>No messages yet.</p>"}
<form method="post" action="/s/${site.key}/chat/${escape(productId)}"><label for="name">Your name</label><input id="name" name="name" maxlength="40" required value="${text(profile?.name)}">
<label for="body">Message</label><textarea id="body" name="body" rows="3" maxlength="1000" required></textarea><button type="submit">Send</button></form>
<p class="small">Reload to see new messages.</p>`);
    });
  });

  app.post(`${root}/chat/:product`, async c => {
    const here = await member(c);
    if (here instanceof Response) return here;
    const { site, hash, has } = here, productId = param(c, "product"), { chat: source } = await pagesOf(c.env, site);
    if (!has.has(productId) || !source) return closed();
    const sent = await posted(c, site, "chat", 30);
    if (sent instanceof Response) return sent;
    // A member cannot pass for the team.
    const name = (sent.get("name") ?? "").replace(/[\u0000-\u001f\u007f·]/g, " ").trim().slice(0, 40);
    const body = (sent.get("body") ?? "").replace(/\r\n/g, "\n").trim().slice(0, 1000);
    if (!name || !body || /^team$/i.test(name)) return note("Not sent", "Write your own name and a message.", 400);
    const path = `${memberPath(site, hash)}profile`;
    const profile = await readJson<Profile>(c.env, path);
    if (profile && profile.name !== name) await writeJson(c.env, path, { ...profile, name });
    return held(c.env, source, async db => {
      await db.insert(source.tables.chat, { product_id: productId, author: name, body }, "site_member");
      return to(`/s/${site.key}/chat/${productId}`);
    });
  });

  /** Whop's events for seller accounts. Who bought is taken from what we set at checkout, never from a name. */
  app.post("/public-sites-webhook/whop", async c => {
    if (!configured(c.env) || !c.env.WHOP_SITES_WEBHOOK_SECRET) return closed();
    let raw: string;
    try { raw = new TextDecoder().decode(await readBoundedRequestBytes(c.req.raw, 128 * 1024)); }
    catch { return c.json({ error_code: "request_too_large" }, 413); }
    const event = await whopEvent(c.env, raw, c.req.raw.headers);
    if (event === null) return c.json({ error_code: "invalid_signature" }, 401);
    const ignored = () => c.json({ applied: false });
    if (!event) return ignored();
    const paidTarget = event.type === "paid" && KEY.test(event.site) && HASH.test(event.buyer)
      && /^[A-Za-z0-9_-]{1,64}$/.test(event.product) ? await readJson<Published>(c.env, recordPath(event.site)) : null;
    const paidProfile = paidTarget ? await readJson<Profile>(c.env, `${memberPath(paidTarget, event.buyer)}profile`) : null;
    if (event.type === "paid" && (!paidTarget || !paidProfile)) return ignored();
    try {
      const result = await withReceipt<{ applied: boolean } | { error_code: "purchase_unknown" }>(paymentWebhookReceipt(c.env, event), async () => {
        if (event.type === "paid") {
          const site = paidTarget!, profile = paidProfile!, buyer = event.buyer, product = event.product;
          const changed = await setGrant(c.env, site, buyer, product, { ref: event.ref, status: "active", at: event.at });
          if (changed) await recordAudit(c.env.PLATFORM_DB, { tenantId: site.tenantId, eventType: "extension_payment_reconciled",
            actorId: "provider:whop", resourceType: "extension_order", resourceId: event.ref, action: "paid",
            metadata: { spaceId: site.spaceId, projectId: site.projectId, installationId: site.installationId, productId: product } });
          const space = await activeSpace(c.env.PLATFORM_DB, site.tenantId, site.spaceId);
          if (changed && space && !site.down && (await access(c.env, site, buyer)).has(product) && await mayEmail(c.env, site, buyer))
            await sendLink(c.env, site, space.name, profile.email, buyer);
          return { value: { applied: changed } };
        }
        // A refund may not carry the checkout's metadata, so every published site is asked for the purchase.
        const paths = KEY.test(event.site) ? [recordPath(event.site)] : await keysUnder(c.env, "public-sites/");
        for (const path of paths) {
          const site = await readJson<Published>(c.env, path);
          const order = site ? await readJson<Order>(c.env, `${of(site)}orders/${event.ref}`) : null;
          if (!site || !order) continue;
          const changed = await setGrant(c.env, site, order.hash, order.productId, { ref: event.ref, status: event.type, at: event.at });
          if (changed) await recordAudit(c.env.PLATFORM_DB, { tenantId: site.tenantId, eventType: "extension_payment_reconciled",
            actorId: "provider:whop", resourceType: "extension_order", resourceId: event.ref, action: event.type,
            metadata: { spaceId: site.spaceId, projectId: site.projectId, installationId: site.installationId, productId: order.productId } });
          return { value: { applied: changed } };
        }
        // A missing order is transient: release the receipt so provider redelivery can reconcile it later.
        return { value: { error_code: "purchase_unknown" as const }, retry: true };
      });
      if (result.duplicate) return c.json({ applied: false, duplicate: true });
      return "error_code" in result.value ? c.json(result.value, 503) : c.json(result.value);
    } catch (error) {
      if (error instanceof Error && error.message === "payment_event_id_conflict") return c.json({ error_code: "payment_event_id_conflict" }, 409);
      console.error("[sites] payment reconciliation failed", errorLabel(error));
      return c.json({ error_code: "payment_reconciliation_unavailable" }, 503);
    }
  });
}

// ---- removal

/** Called when an extension is removed: its site closes at once and the buyers' details are deleted. */
export async function removeMemberSite(env: Env, tenantId: string, spaceId: string, installationId: string): Promise<void> {
  if (!env.SCRIPTS_R2) return;
  const prefix = dataPath(tenantId, spaceId, installationId);
  const key = await (await env.SCRIPTS_R2.get(`${prefix}site`))?.text();
  if (key) await env.SCRIPTS_R2.delete(recordPath(key));
  for (const path of await keysUnder(env, prefix)) await env.SCRIPTS_R2.delete(path);
}

export async function eraseSpaceSites(env: Env, tenantId: string, spaceId: string): Promise<void> {
  if (!env.SCRIPTS_R2) return;
  const prefix = dataPath(tenantId, spaceId);
  const installations = new Set((await keysUnder(env, prefix)).map(path => path.slice(prefix.length).split("/")[0]!));
  for (const installationId of installations) if (installationId !== "account") await removeMemberSite(env, tenantId, spaceId, installationId);
  await env.SCRIPTS_R2.delete(`${prefix}account`);
}

export function registerExtensionSiteRoutes(app: Hono<{ Bindings: Env }>, manageable: ProjectGate): void {
  registerOwnerRoutes(app, manageable);
  registerVisitorRoutes(app);
}
