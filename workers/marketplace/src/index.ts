import { validateMarketplacePricing, type MarketplacePricingModel } from "@naelao/billing-core";
import { builtInListings } from "./built-in-templates.js";
import { executionProfileCreditsPerHour, isExecutionProfileName, minimumPlanForExecutionProfile } from "@naelao/entitlements";
import { errorResponse, mintInternalToken, parseBoundedInteger, requestId, requireInternalHmac, readBoundedRequestText, RequestBodyTooLargeError, signInternalRequest } from "@naelao/http";
import { verifyArtifactCertificate, type ConformanceCertificate } from "@naelao/security";
import { Hono } from "hono";
import { buildListingSearch } from "./listing-search.js";
import { traced, traceHandlers } from "../../../packages/tracing/src/index.js";

interface Env {
  REFERENCE_TEMPLATES_ENABLED?: string;
  ENVIRONMENT: string;
  PLATFORM_SECRET: string;
  PLATFORM_DB: D1Database;
  BILLING_WORKER?: Fetcher;
  /** Explicitly configured public Marketplace origin used for licensed-checkout return URLs. */
  MARKETPLACE_WEB_URL?: string;
}
interface Listing {
  id: string; space_type_id: string; tenant_id: string; author_name: string;
  developer_user_id: string | null;
  name: string; description: string; long_description: string | null; category: string;
  tags_json: string; preview_config_json: string | null; pricing: string;
  pricing_model: MarketplacePricingModel; price_cents: number; plan_gated_features_json: string;
  conformance_artifact_json: string | null; conformance_certificate_json: string | null;
  status: string; install_count: number; avg_rating: number; rating_count: number;
  published_at: string | null; created_at: string; updated_at: string;
}
interface MarketplaceRefundCaseRow {
  id: string;
  listing_id: string;
  audience: "buyer" | "author";
  refund_amount_cents: number | null;
  currency: string;
  state: "review_required" | "unmatched_purchase" | "unmatched_subscription" | "policy_conflict";
  created_at: string;
  case_type: "fixed_license" | "template_subscription";
}
function identity(c: { req: { header(name: string): string | undefined } }) {
  return { tenantId: c.req.header("x-naelao-tenant-id") ?? "", userId: c.req.header("x-naelao-user-id") ?? "", role: c.req.header("x-naelao-role") ?? "member" };
}
type JsonBodyResult<T> = { ok: true; body: T } | { ok: false; status: 400 | 413 };
async function readJsonBody<T>(request: Request, maximumBytes = 256 * 1024): Promise<JsonBodyResult<T>> {
  let text: string;
  try { text = await readBoundedRequestText(request, maximumBytes); }
  catch (error) { return { ok: false, status: error instanceof RequestBodyTooLargeError ? 413 : 400 }; }
  try { return { ok: true, body: JSON.parse(text) as T }; }
  catch { return { ok: false, status: 400 }; }
}
function bodyError(c: { json: (body: unknown, status: 400 | 413) => Response }, status: 400 | 413) {
  return c.json({ error_code: status === 413 ? "payload_too_large" : "bad_request" }, status);
}
function parse(raw: string | null, fallback: unknown = null): unknown {
  try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}
function publicPlanGatedFeatures(raw: string): string[] {
  const value = parse(raw, []);
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((feature): feature is string => typeof feature === "string")
    .map(feature => feature.trim().slice(0, 120)).filter(Boolean))].slice(0, 64);
}
export function publicTemplateRequirements(raw: string | null) {
  const value = parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) return { extensions: [], credentials: [], runtimes: [], runtime_profiles: [] };
  const blueprint = value as Record<string, unknown>;
  const extensionIds = Array.isArray(blueprint.requiredExtensions)
    ? [...new Set(blueprint.requiredExtensions.filter((id): id is string => typeof id === "string" && /^ext_[a-z0-9_-]{2,62}$/.test(id)))].sort()
    : [];
  const versions = blueprint.requiredExtensionVersions && typeof blueprint.requiredExtensionVersions === "object" && !Array.isArray(blueprint.requiredExtensionVersions)
    ? blueprint.requiredExtensionVersions as Record<string, unknown> : {};
  const extensions = extensionIds.map(id => ({ id, ...(typeof versions[id] === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(versions[id] as string) ? { version: versions[id] as string } : {}) }));
  const credentials = Array.isArray(blueprint.requiredCredentials) ? blueprint.requiredCredentials.flatMap(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const credential = item as Record<string, unknown>;
    if (typeof credential.name !== "string" || typeof credential.description !== "string" || typeof credential.required !== "boolean") return [];
    return [{ name: credential.name.slice(0, 120), description: credential.description.slice(0, 500), required: credential.required }];
  }).slice(0, 64) : [];
  const runtimes = Array.isArray(blueprint.projects) ? blueprint.projects.flatMap(project => {
    if (!project || typeof project !== "object" || Array.isArray(project)) return [];
    const record = project as Record<string, unknown>;
    if (!Array.isArray(record.runtimeRequirements)) return [];
    const projectId = typeof record.id === "string" ? record.id.slice(0, 128) : typeof record.name === "string" ? record.name.slice(0, 128) : "project";
    return record.runtimeRequirements.flatMap(requirement => {
      if (!requirement || typeof requirement !== "object" || Array.isArray(requirement)) return [];
      const runtime = requirement as Record<string, unknown>;
      if (typeof runtime.id !== "string" || typeof runtime.required !== "boolean" || !Array.isArray(runtime.capabilities)
        || runtime.capabilities.length > 32 || runtime.capabilities.some(capability => typeof capability !== "string")) return [];
      return [{ project_id: projectId, id: runtime.id.slice(0, 128), required: runtime.required,
        capabilities: (runtime.capabilities as string[]).map(capability => capability.slice(0, 64)) }];
    });
  }).slice(0, 128) : [];
  // MS-51: the template's declared Project runtime. The plan floor and credit rate come from the same entitlement helpers the
  // allocation meter uses; the publish gate already filled in the size, so this needs no call to Agents.
  const runtime_profiles = Array.isArray(blueprint.projects) ? blueprint.projects.flatMap(project => {
    if (!project || typeof project !== "object" || Array.isArray(project)) return [];
    const record = project as Record<string, unknown>, runtime = record.runtime;
    if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) return [];
    const declared = runtime as Record<string, unknown>;
    if (typeof declared.imageProfile !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(declared.imageProfile)) return [];
    const size = isExecutionProfileName(declared.sizeProfile) ? declared.sizeProfile : null;
    return [{ project_id: typeof record.id === "string" ? record.id.slice(0, 128) : typeof record.name === "string" ? record.name.slice(0, 128) : "project",
      image_profile: declared.imageProfile, size_profile: size, required: declared.required !== false,
      minimum_plan: size ? minimumPlanForExecutionProfile(size) : null, credits_per_hour: size ? Math.round(executionProfileCreditsPerHour(size) * 100) / 100 : null }];
  }).slice(0, 128) : [];
  return { extensions, credentials, runtimes, runtime_profiles };
}
function publicListing(row: Listing) {
  // Explicit allowlist: `SELECT *` may acquire internal columns as migrations evolve.
  return {
    id: row.id,
    space_type_id: row.space_type_id,
    author_name: row.author_name,
    name: row.name,
    description: row.description,
    long_description: row.long_description,
    category: row.category,
    pricing: row.pricing,
    pricing_model: row.pricing_model,
    price_cents: row.price_cents,
    status: row.status,
    install_count: row.install_count,
    avg_rating: row.avg_rating,
    rating_count: row.rating_count,
    published_at: row.published_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    tags: parse(row.tags_json, []),
    preview_config: parse(row.preview_config_json),
    planGatedFeatures: publicPlanGatedFeatures(row.plan_gated_features_json),
    requirements: publicTemplateRequirements(row.conformance_artifact_json),
  };
}
async function certified(env: Env, id: string, artifact: unknown, receipt: unknown) {
  return !!artifact && typeof artifact === "object" && (artifact as Record<string, unknown>).id === id &&
    await verifyArtifactCertificate(artifact, receipt as ConformanceCertificate | undefined, env.PLATFORM_SECRET, "state-delta");
}
async function certifiedListing(env: Env, row: Listing) {
  const receipt = parse(row.conformance_certificate_json) as ConformanceCertificate | null;
  return receipt?.issuerTenantId === row.tenant_id && certified(env, row.space_type_id, parse(row.conformance_artifact_json), receipt);
}
function positive(raw: string | undefined, fallback: number, max: number) {
  const value = Number(raw); return Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback;
}
export const app = new Hono<{ Bindings: Env }>();
app.use("*", requestId);
app.use("*", async (c, next) => { if (!c.env.PLATFORM_SECRET) throw new Error("Missing PLATFORM_SECRET"); await next(); });
const requireSignedMutation = requireInternalHmac((c) => (c as unknown as { env: Env }).env.PLATFORM_SECRET);
app.use("*", async (c, next) => {
  // Public catalog reads need no identity. All state changes must arrive through the
  // authenticated router, which replaces client identity headers and signs the tenant.
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
  return requireSignedMutation(c, next);
});
app.get("/health", c => c.json({ status: "ok", service: "marketplace", env: c.env.ENVIRONMENT }));

// D1 is authoritative. Search remains useful without an embedding provider; no fabricated vectors.
app.get("/v1/marketplace", async (c) => {
  const page = positive(c.req.query("page"), 1, 10000);
  const limit = positive(c.req.query("per_page") ?? c.req.query("limit"), 20, 100);
  const offset = c.req.query("offset") === undefined
    ? (page - 1) * limit
    : parseBoundedInteger(c.req.query("offset"), 0, 0, 100_000);
  // D17.8.3: free-text search goes through the FTS5 index; a query with no searchable words returns nothing.
  const q = c.req.query("q") ?? "";
  const category = c.req.query("category") ?? undefined;
  const sortParam = c.req.query("sort");
  const search = q ? buildListingSearch({ q, ...(category ? { category } : {}), ...(sortParam ? { sort: sortParam } : {}), limit, offset }) : null;
  // Built-in templates have no listing row. Only a caller that can install them asks, on the first page.
  const shipped = c.env.REFERENCE_TEMPLATES_ENABLED === "true" && c.req.query("built_in") === "1" && offset === 0 ? builtInListings(q, category) : [];
  if (q && !search) return c.json({ data: [], meta: { total: 0, page, per_page: limit } });
  if (search) {
    const [rows, count] = await Promise.all([
      c.env.PLATFORM_DB.prepare(search.listSql).bind(...search.listValues).all<Listing>(),
      c.env.PLATFORM_DB.prepare(search.countSql).bind(...search.countValues).first<{ total: number }>(),
    ]);
    return c.json({ data: [...shipped, ...rows.results.map(publicListing)], meta: { total: (count?.total ?? 0) + shipped.length, page, per_page: limit } });
  }
  const clauses = ["status = 'published'"]; const values: unknown[] = [];
  if (category) { clauses.push("category = ?"); values.push(category); }
  const where = clauses.join(" AND ");
  const sort = c.req.query("sort") === "rating" ? "avg_rating DESC" : c.req.query("sort") === "newest" ? "published_at DESC" : "install_count DESC";
  const [rows, count] = await Promise.all([
    c.env.PLATFORM_DB.prepare(`SELECT * FROM marketplace_listings WHERE ${where} ORDER BY ${sort}, id LIMIT ? OFFSET ?`).bind(...values, limit, offset).all<Listing>(),
    c.env.PLATFORM_DB.prepare(`SELECT COUNT(*) AS total FROM marketplace_listings WHERE ${where}`).bind(...values).first<{ total: number }>(),
  ]);
  return c.json({ data: [...shipped, ...rows.results.map(publicListing)], meta: { total: (count?.total ?? 0) + shipped.length, page, per_page: limit } });
});
app.get("/v1/marketplace/:id", async (c) => {
  const row = await c.env.PLATFORM_DB.prepare("SELECT * FROM marketplace_listings WHERE id = ? AND status = 'published'").bind(c.req.param("id")).first<Listing>();
  return row ? c.json(publicListing(row)) : c.json({ error_code: "not_found" }, 404);
});
app.get("/v1/marketplace/:id/license-status", async c => {
  const { tenantId, userId } = identity(c);
  if (!tenantId || !userId) return c.json({ error_code: "unauthorized" }, 401);
  const listingId = c.req.param("id");
  const listing = await c.env.PLATFORM_DB.prepare("SELECT id, pricing_model, price_cents FROM marketplace_listings WHERE id = ? AND status = 'published'")
    .bind(listingId).first<{ id: string; pricing_model: string; price_cents: number }>();
  if (!listing) return c.json({ error_code: "not_found" }, 404);
  const [purchase, fork] = await Promise.all([
    c.env.PLATFORM_DB.prepare("SELECT id FROM marketplace_license_purchases WHERE tenant_id = ? AND listing_id = ? LIMIT 1")
      .bind(tenantId, listingId).first<{ id: string }>(),
    c.env.PLATFORM_DB.prepare("SELECT id FROM marketplace_forks WHERE tenant_id = ? AND listing_id = ? LIMIT 1")
      .bind(tenantId, listingId).first<{ id: string }>(),
  ]);
  const licensed = listing.pricing_model !== "fixed_license" || listing.price_cents <= 0 || !!purchase;
  return c.json({ listing_id: listingId, licensed, forked: !!fork,
    status: fork ? "forked" : licensed ? "available" : "license_required" }, { headers: { "cache-control": "private, no-store" } });
});
app.get("/v1/marketplace/:id/refund-cases", async c => {
  const { tenantId, userId } = identity(c);
  if (!tenantId || !userId) return c.json({ error_code: "unauthorized" }, 401);
  const listingId = c.req.param("id");
  if (!listingId || listingId.length > 160) return c.json({ error_code: "invalid_listing_id" }, 400);
  const [fixedResult, subscriptionResult] = await Promise.all([
    c.env.PLATFORM_DB.prepare(`SELECT id,listing_id,
      CASE WHEN tenant_id=? THEN 'buyer' ELSE 'author' END AS audience,
      refund_amount_cents,currency,state,created_at,'fixed_license' AS case_type
    FROM marketplace_license_refund_cases
    WHERE listing_id=? AND (tenant_id=? OR EXISTS (
      SELECT 1 FROM marketplace_listings l WHERE l.id=marketplace_license_refund_cases.listing_id AND l.tenant_id=?
    ))
    ORDER BY created_at DESC,id DESC LIMIT 20`).bind(tenantId, listingId, tenantId, tenantId).all<MarketplaceRefundCaseRow>(),
    c.env.PLATFORM_DB.prepare(`SELECT id,listing_id,
      CASE WHEN EXISTS (SELECT 1 FROM spaces s WHERE s.id=marketplace_template_subscription_refund_cases.space_id AND s.tenant_id=?)
        THEN 'buyer' ELSE 'author' END AS audience,
      refund_amount_cents,currency,state,created_at,'template_subscription' AS case_type
    FROM marketplace_template_subscription_refund_cases
    WHERE listing_id=? AND (
      EXISTS (SELECT 1 FROM spaces s WHERE s.id=marketplace_template_subscription_refund_cases.space_id AND s.tenant_id=?)
      OR EXISTS (SELECT 1 FROM marketplace_listings l WHERE l.id=marketplace_template_subscription_refund_cases.listing_id AND l.tenant_id=?)
    ) ORDER BY created_at DESC,id DESC LIMIT 20`).bind(tenantId, listingId, tenantId, tenantId).all<MarketplaceRefundCaseRow>(),
  ]);
  const cases = [...(fixedResult.results ?? []), ...(subscriptionResult.results ?? [])]
    .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id))
    .slice(0, 20);
  await c.env.PLATFORM_DB.prepare(`INSERT INTO audit_log
    (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data)
    VALUES (?,? ,?,'marketplace_user','marketplace_refund_status_viewed','marketplace_listing',?,?)`)
    .bind(crypto.randomUUID(), tenantId, userId, listingId, JSON.stringify({ result_count: cases.length,
      fixed_license_count: fixedResult.results?.length ?? 0, template_subscription_count: subscriptionResult.results?.length ?? 0 })).run();
  return c.json({ cases, policy: "review_only_no_automatic_access_earning_or_payout_change" }, {
    headers: { "cache-control": "private, no-store" },
  });
});
app.post("/v1/marketplace", async (c) => {
  const { tenantId } = identity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized" }, 401);
  const parsed = await readJsonBody<{
    space_type_id: string; author_name?: string; name: string; description: string; long_description?: string;
    category: string; tags?: string[]; preview_config?: Record<string, unknown>;
    pricing_model?: MarketplacePricingModel; price_cents?: number; planGatedFeatures?: string[];
    conformance_artifact?: Record<string, unknown>; conformance_certificate?: ConformanceCertificate;
  }>(c.req.raw);
  if (!parsed.ok) return bodyError(c, parsed.status);
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error_code: "bad_request" }, 400);
  if (!body.space_type_id || !body.name || !body.description || !body.category) return c.json({ error_code: "bad_request" }, 400);
  if (!await certified(c.env, body.space_type_id, body.conformance_artifact, body.conformance_certificate) || body.conformance_certificate?.issuerTenantId !== tenantId) return c.json({ error_code: "conformance_certificate_invalid" }, 422);
  const pricing = { pricing_model: body.pricing_model ?? "freemium_tiered", price_cents: body.price_cents ?? 0, planGatedFeatures: body.planGatedFeatures ?? [] };
  const validation = validateMarketplacePricing(pricing);
  if (!validation.valid) return c.json({ error_code: "invalid_marketplace_pricing", errors: validation.errors }, 422);
  const id = crypto.randomUUID();
  await c.env.PLATFORM_DB.prepare(`INSERT INTO marketplace_listings
    (id, space_type_id, tenant_id, developer_user_id, author_name, name, description, long_description, category, tags_json, preview_config_json, pricing, pricing_model, price_cents, plan_gated_features_json, conformance_artifact_json, conformance_certificate_json, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`).bind(
      id, body.space_type_id, tenantId, identity(c).userId || null, body.author_name ?? "", body.name, body.description, body.long_description ?? null,
      body.category, JSON.stringify(body.tags ?? []), body.preview_config ? JSON.stringify(body.preview_config) : null,
      pricing.pricing_model === "fixed_license" ? "paid" : "free", pricing.pricing_model, pricing.price_cents,
      JSON.stringify(pricing.planGatedFeatures), JSON.stringify(body.conformance_artifact), JSON.stringify(body.conformance_certificate),
    ).run();
  return c.json({ id, status: "pending" }, 201);
});
app.patch("/v1/marketplace/:id/review", async (c) => {
  if (identity(c).role !== "platform_admin") return c.json({ error_code: "forbidden" }, 403);
  const parsed = await readJsonBody<{ action: "approve" | "reject"; rejection_reason?: string }>(c.req.raw);
  if (!parsed.ok) return bodyError(c, parsed.status);
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error_code: "bad_request" }, 400);
  if (body.action !== "approve" && body.action !== "reject") return c.json({ error_code: "bad_request" }, 400);
  const row = await c.env.PLATFORM_DB.prepare("SELECT * FROM marketplace_listings WHERE id = ?").bind(c.req.param("id")).first<Listing>();
  if (!row) return c.json({ error_code: "not_found" }, 404);
  if (body.action === "approve") {
    if (!await certifiedListing(c.env, row)) return c.json({ error_code: "conformance_certificate_invalid" }, 422);
    const validation = validateMarketplacePricing({ pricing_model: row.pricing_model, price_cents: row.price_cents, planGatedFeatures: parse(row.plan_gated_features_json, []) as string[] });
    if (!validation.valid) return c.json({ error_code: "invalid_marketplace_pricing", errors: validation.errors }, 422);
  }
  const status = body.action === "approve" ? "published" : "rejected";
  await c.env.PLATFORM_DB.prepare("UPDATE marketplace_listings SET status = ?, published_at = ?, review_note = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(status, status === "published" ? new Date().toISOString() : null, body.rejection_reason ?? null, row.id).run();
  return c.json({ id: row.id, status });
});
app.post("/v1/marketplace/:id/reviews", async (c) => {
  const { tenantId, userId } = identity(c);
  if (!tenantId || !userId) return c.json({ error_code: "unauthorized" }, 401);
  const parsed = await readJsonBody<{ rating: number; body?: string; comment?: string; reviewer_name?: string }>(c.req.raw);
  if (!parsed.ok) return bodyError(c, parsed.status);
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error_code: "bad_request" }, 400);
  if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) return c.json({ error_code: "bad_request" }, 400);
  if (body.reviewer_name !== undefined && typeof body.reviewer_name !== "string") return c.json({ error_code: "bad_request" }, 400);
  const reviewerName = (typeof body.reviewer_name === "string" ? body.reviewer_name.trim().slice(0, 80) : "") || "Member";
  const reviewText: unknown = body.body ?? body.comment ?? null;
  if (reviewText !== null && typeof reviewText !== "string") return c.json({ error_code: "bad_request" }, 400);
  if (typeof reviewText === "string" && new TextEncoder().encode(reviewText).byteLength > 5_000) return c.json({ error_code: "review_size_limit" }, 413);
  const listing = await c.env.PLATFORM_DB.prepare("SELECT id FROM marketplace_listings WHERE id = ? AND status = 'published'").bind(c.req.param("id")).first();
  if (!listing) return c.json({ error_code: "not_found" }, 404);
  // Install-gated reviews (K1.b, ruling R-B10): only a tenant that forked or licensed the listing may review it.
  const [fork, purchase] = await Promise.all([
    c.env.PLATFORM_DB.prepare("SELECT id FROM marketplace_forks WHERE tenant_id = ? AND listing_id = ? LIMIT 1").bind(tenantId, c.req.param("id")).first<{ id: string }>(),
    c.env.PLATFORM_DB.prepare("SELECT id FROM marketplace_license_purchases WHERE tenant_id = ? AND listing_id = ? LIMIT 1").bind(tenantId, c.req.param("id")).first<{ id: string }>(),
  ]);
  if (!fork && !purchase) return c.json({ error_code: "review_requires_install" }, 403);
  const id = crypto.randomUUID(); const now = new Date().toISOString();
  await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare(`INSERT INTO marketplace_reviews (id, listing_id, tenant_id, reviewer_name, rating, body, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (listing_id, tenant_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = excluded.updated_at`)
      .bind(id, c.req.param("id"), tenantId, reviewerName, body.rating, reviewText, now, now),
    c.env.PLATFORM_DB.prepare(`UPDATE marketplace_listings SET avg_rating = (SELECT AVG(rating) FROM marketplace_reviews WHERE listing_id = ?),
      rating_count = (SELECT COUNT(*) FROM marketplace_reviews WHERE listing_id = ?), updated_at = ? WHERE id = ?`).bind(c.req.param("id"), c.req.param("id"), now, c.req.param("id")),
  ]);
  return c.json({ id, rating: body.rating, created_at: now }, 201);
});
app.get("/v1/marketplace/:id/reviews", async (c) => {
  const listing = await c.env.PLATFORM_DB.prepare("SELECT 1 FROM marketplace_listings WHERE id = ? AND status = 'published'")
    .bind(c.req.param("id")).first();
  if (!listing) return c.json({ error_code: "not_found" }, 404);
  const rows = await c.env.PLATFORM_DB.prepare("SELECT id, reviewer_name AS author_name, rating, body, created_at FROM marketplace_reviews WHERE listing_id = ? ORDER BY created_at DESC LIMIT ?")
    .bind(c.req.param("id"), positive(c.req.query("limit"), 20, 100)).all();
  return c.json({ data: rows.results });
});
app.post("/v1/marketplace/:id/license-checkout", async c => {
  const { tenantId, userId } = identity(c);
  if (!tenantId || !userId) return c.json({ error_code: "unauthorized" }, 401);
  if (!c.env.BILLING_WORKER) return c.json({ error_code: "billing_unavailable" }, 503);
  let marketplaceOrigin: URL;
  try {
    marketplaceOrigin = new URL(c.env.MARKETPLACE_WEB_URL ?? "");
    if (marketplaceOrigin.protocol !== "https:" || marketplaceOrigin.username || marketplaceOrigin.password ||
        marketplaceOrigin.pathname !== "/" || marketplaceOrigin.search || marketplaceOrigin.hash) throw new Error("invalid_origin");
  } catch {
    return c.json({ error_code: "marketplace_checkout_return_url_unconfigured" }, 503);
  }
  const listing = await c.env.PLATFORM_DB.prepare("SELECT * FROM marketplace_listings WHERE id = ? AND status = 'published'")
    .bind(c.req.param("id")).first<Listing>();
  if (!listing) return c.json({ error_code: "not_found" }, 404);
  if (listing.price_cents <= 0) return c.json({ error_code: "license_not_required" }, 409);
  if (!await certifiedListing(c.env, listing)) return c.json({ error_code: "conformance_certificate_invalid" }, 422);
  if (listing.developer_user_id === userId) return c.json({ error_code: "self_purchase_not_allowed" }, 409);
  const response = await traced(c.env.BILLING_WORKER).fetch(await signInternalRequest(new Request("http://billing/internal/marketplace/license-checkout", {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
    body: JSON.stringify({ listing_id: listing.id, buyer_tenant_id: tenantId,
      success_url: new URL(`/listing/${encodeURIComponent(listing.id)}?license=complete`, marketplaceOrigin).toString() }),
  }), c.env.PLATFORM_SECRET));
  return new Response(response.body, { status: response.status, headers: { "content-type": "application/json" } });
});
// Forks keep the certified source immutable. Activation creates tenant-local project state.
app.post("/v1/marketplace/:id/fork", async (c) => {
  const { tenantId } = identity(c);
  if (!tenantId) return c.json({ error_code: "unauthorized" }, 401);
  const row = await c.env.PLATFORM_DB.prepare("SELECT * FROM marketplace_listings WHERE id = ? AND status = 'published'").bind(c.req.param("id")).first<Listing>();
  if (!row) return c.json({ error_code: "not_found" }, 404);
  if (!await certifiedListing(c.env, row)) return c.json({ error_code: "conformance_certificate_invalid" }, 422);
  if (row.price_cents > 0) {
    const purchase = await c.env.PLATFORM_DB.prepare("SELECT id FROM marketplace_license_purchases WHERE tenant_id = ? AND listing_id = ? LIMIT 1")
      .bind(tenantId, row.id).first();
    if (!purchase) return c.json({ error_code: "license_required" }, 402);
  }
  const id = crypto.randomUUID();
  await c.env.PLATFORM_DB.batch([
    c.env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO marketplace_forks (id, tenant_id, listing_id, blueprint_id, artifact_json, certificate_json) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, tenantId, row.id, row.space_type_id, row.conformance_artifact_json, row.conformance_certificate_json),
    c.env.PLATFORM_DB.prepare("UPDATE marketplace_listings SET install_count = (SELECT COUNT(*) FROM marketplace_forks WHERE listing_id = ?), updated_at = datetime('now') WHERE id = ?").bind(row.id, row.id),
  ]);
  return c.json({ space_type_id: row.space_type_id, name: row.name, source_listing_id: row.id }, 201);
});
app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));
export default traceHandlers({ fetch: app.fetch }) satisfies ExportedHandler<Env>;
