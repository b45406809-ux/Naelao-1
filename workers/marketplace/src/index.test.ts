import { mintInternalToken } from "@naelao/http";
import { certifyStateDeltaArtifact } from "@naelao/security";
import { describe, expect, it } from "vitest";
import { app } from "./index.js";

const secret = "marketplace-worker-route-test-secret";

interface FakeState {
  listings: Array<Record<string, unknown>>;
  forks: Array<{ id: string; tenant_id: string; listing_id: string }>;
  purchases: Array<{ id: string; tenant_id: string; listing_id: string }>;
  reviews: Array<Record<string, unknown>>;
  queries: Array<{ sql: string; values: unknown[] }>;
}

// In-memory D1 stand-in. It answers only the statements the routes under test issue and enforces the
// UNIQUE (tenant_id, listing_id) constraint of marketplace_forks the way INSERT OR IGNORE would.
function fakeDb(state: FakeState) {
  const statement = (sql: string, values: unknown[]) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    async first<T>(): Promise<T | null> {
      state.queries.push({ sql, values });
      if (sql.includes("FROM marketplace_license_purchases")) {
        return (state.purchases.find(row => row.tenant_id === values[0] && row.listing_id === values[1]) ?? null) as T | null;
      }
      if (sql.includes("FROM marketplace_forks")) {
        return (state.forks.find(row => row.tenant_id === values[0] && row.listing_id === values[1]) ?? null) as T | null;
      }
      if (sql.includes("FROM marketplace_listings")) {
        const row = state.listings.find(listing => listing.id === values[0]
          && (!sql.includes("status = 'published'") || listing.status === "published"));
        return (row ?? null) as T | null;
      }
      return null;
    },
    async all<T>() {
      state.queries.push({ sql, values });
      return { results: [] as T[] };
    },
    async run() {
      state.queries.push({ sql, values });
      if (sql.startsWith("INSERT OR IGNORE INTO marketplace_forks")) {
        const [id, tenantId, listingId] = values as string[];
        if (!state.forks.some(row => row.tenant_id === tenantId && row.listing_id === listingId)) {
          state.forks.push({ id: id!, tenant_id: tenantId!, listing_id: listingId! });
        }
      }
      if (sql.startsWith("INSERT INTO marketplace_reviews")) {
        const [id, listingId, tenantId, reviewerName, rating, body, createdAt] = values;
        const existing = state.reviews.find(row => row.listing_id === listingId && row.tenant_id === tenantId);
        if (existing) Object.assign(existing, { rating, body, reviewer_name: reviewerName });
        else state.reviews.push({ id, listing_id: listingId, tenant_id: tenantId, reviewer_name: reviewerName, rating, body, created_at: createdAt });
      }
      if (sql.startsWith("UPDATE marketplace_listings SET install_count")) {
        const listingId = values[0];
        const listing = state.listings.find(row => row.id === listingId);
        if (listing) listing.install_count = state.forks.filter(row => row.listing_id === listingId).length;
      }
      return { success: true, meta: { changes: 1 } };
    },
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: Array<{ run: () => Promise<unknown> }>) => {
      const results = [];
      for (const next of statements) results.push(await next.run());
      return results;
    },
  };
}

async function certifiedListing(overrides: Record<string, unknown> = {}) {
  const artifact = { id: "type-a", version: 1 };
  const certificate = await certifyStateDeltaArtifact(artifact, {}, {
    runner: "naelao-state-delta-v1", passed: 50, total: 50, securityViolations: 0,
    tokensUsed: 0, maximumCostUpperBoundUsd: 0.025, diagnostics: [],
  }, secret, "author-tenant");
  if (!certificate) throw new Error("test_certificate_unavailable");
  return {
    id: "listing-a", tenant_id: "author-tenant", developer_user_id: "author-user", name: "Support template",
    description: "A support template.", category: "support", tags_json: "[]", status: "published",
    pricing_model: "freemium_tiered", price_cents: 0, plan_gated_features_json: "[]",
    space_type_id: "type-a", conformance_artifact_json: JSON.stringify(artifact),
    conformance_certificate_json: JSON.stringify(certificate), install_count: 0, avg_rating: 0, rating_count: 0,
    ...overrides,
  };
}

function freshState(listings: Array<Record<string, unknown>>, extra: Partial<FakeState> = {}): FakeState {
  return { listings, forks: [], purchases: [], reviews: [], queries: [], ...extra };
}

async function signedHeaders(tenantId = "buyer-tenant", userId = "buyer-user") {
  return {
    "content-type": "application/json",
    "x-naelao-tenant-id": tenantId,
    "x-naelao-user-id": userId,
    "x-naelao-role": "owner",
    "x-naelao-internal-token": await mintInternalToken(secret, tenantId),
  };
}

function env(state: FakeState) {
  return { ENVIRONMENT: "test", PLATFORM_SECRET: secret, PLATFORM_DB: fakeDb(state) } as never;
}

describe("marketplace catalog routes", () => {
  it("escapes LIKE wildcards in the search term and only queries published listings", async () => {
    const state = freshState([await certifiedListing()]);
    const response = await app.request("/v1/marketplace?q=50%25_off", {}, env(state));
    expect(response.status).toBe(200);
    const listQuery = state.queries.find(query => query.sql.includes("marketplace_listings_fts MATCH"));
    expect(listQuery?.sql).toContain("l.status = 'published'");
    expect(listQuery?.sql).not.toContain("LIKE");
    // Each word is a quoted prefix term, so the wildcard characters are plain words, not patterns.
    expect(listQuery?.values[0]).toBe('"50"* "off"*');
  });

  it("returns 404 for a listing that is not published", async () => {
    const pending = await certifiedListing({ id: "listing-pending", status: "pending" });
    const state = freshState([pending]);
    const response = await app.request("/v1/marketplace/listing-pending", {}, env(state));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error_code: "not_found" });
  });

  it("does not expose the conformance certificate or the author tenant in public listings", async () => {
    const state = freshState([await certifiedListing()]);
    const response = await app.request("/v1/marketplace/listing-a", {}, env(state));
    const body = JSON.stringify(await response.json());
    expect(response.status).toBe(200);
    expect(body).not.toContain("conformance_certificate");
    expect(body).not.toContain("author-tenant");
    expect(body).not.toContain("developer_user_id");
  });
});

describe("marketplace mutation auth", () => {
  it("rejects an unsigned listing creation before any write", async () => {
    const state = freshState([]);
    const response = await app.request("/v1/marketplace", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "attacker-tenant" },
      body: JSON.stringify({ space_type_id: "type-a", name: "x", description: "x", category: "support" }),
    }, env(state));
    expect([401, 403]).toContain(response.status);
    expect(state.queries.filter(query => query.sql.startsWith("INSERT"))).toHaveLength(0);
  });

  it("rejects a listing whose conformance certificate belongs to another tenant", async () => {
    const state = freshState([]);
    const listing = await certifiedListing();
    const response = await app.request("/v1/marketplace", {
      method: "POST", headers: await signedHeaders("someone-else"),
      body: JSON.stringify({ space_type_id: "type-a", name: "x", description: "x", category: "support",
        conformance_artifact: JSON.parse(listing.conformance_artifact_json as string),
        conformance_certificate: JSON.parse(listing.conformance_certificate_json as string) }),
    }, env(state));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error_code: "conformance_certificate_invalid" });
    expect(state.queries.filter(query => query.sql.startsWith("INSERT"))).toHaveLength(0);
  });
});

describe("marketplace fork routes", () => {
  it("refuses a paid fork without a purchase with 402 and writes nothing", async () => {
    const paid = await certifiedListing({ pricing_model: "fixed_license", price_cents: 2500 });
    const state = freshState([paid]);
    const response = await app.request("/v1/marketplace/listing-a/fork", {
      method: "POST", headers: await signedHeaders(), body: "{}",
    }, env(state));
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error_code: "license_required" });
    expect(state.forks).toHaveLength(0);
  });

  it("forks a paid listing once the buyer tenant holds a purchase", async () => {
    const paid = await certifiedListing({ pricing_model: "fixed_license", price_cents: 2500 });
    const state = freshState([paid], { purchases: [{ id: "purchase-a", tenant_id: "buyer-tenant", listing_id: "listing-a" }] });
    const response = await app.request("/v1/marketplace/listing-a/fork", {
      method: "POST", headers: await signedHeaders(), body: "{}",
    }, env(state));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ source_listing_id: "listing-a", space_type_id: "type-a" });
    expect(state.forks).toHaveLength(1);
  });

  it("keeps one fork per tenant and listing on repeated forks and recomputes install_count", async () => {
    const state = freshState([await certifiedListing()]);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await app.request("/v1/marketplace/listing-a/fork", {
        method: "POST", headers: await signedHeaders(), body: "{}",
      }, env(state));
      expect(response.status).toBe(201);
    }
    expect(state.forks).toHaveLength(1);
    expect(state.listings[0]!.install_count).toBe(1);
  });

  it("does not fork a listing that is not published", async () => {
    const pending = await certifiedListing({ status: "pending" });
    const state = freshState([pending]);
    const response = await app.request("/v1/marketplace/listing-a/fork", {
      method: "POST", headers: await signedHeaders(), body: "{}",
    }, env(state));
    expect(response.status).toBe(404);
    expect(state.forks).toHaveLength(0);
  });
});

describe("marketplace reviews are install-gated and carry a reviewer-chosen name", () => {
  it("refuses a review from a tenant that has neither forked nor licensed the listing", async () => {
    const state = freshState([await certifiedListing()]);
    const response = await app.request("/v1/marketplace/listing-a/reviews", {
      method: "POST", headers: await signedHeaders("stranger-tenant"), body: JSON.stringify({ rating: 5, body: "great" }),
    }, env(state));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "review_requires_install" });
    expect(state.reviews).toHaveLength(0);
  });

  it("accepts a review from a forking tenant and stores the reviewer-chosen display name, not the user id", async () => {
    const state = freshState([await certifiedListing()], { forks: [{ id: "fork-a", tenant_id: "buyer-tenant", listing_id: "listing-a" }] });
    const response = await app.request("/v1/marketplace/listing-a/reviews", {
      method: "POST", headers: await signedHeaders("buyer-tenant", "buyer-user"),
      body: JSON.stringify({ rating: 4, body: "works", reviewer_name: "  Dana R.  " }),
    }, env(state));
    expect(response.status).toBe(201);
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]!.reviewer_name).toBe("Dana R.");
    expect(state.reviews[0]!.reviewer_name).not.toBe("buyer-user");
  });

  it("accepts a review from a licensed tenant of a paid listing", async () => {
    const paid = await certifiedListing({ pricing_model: "fixed_license", price_cents: 2500 });
    const state = freshState([paid], { purchases: [{ id: "purchase-a", tenant_id: "buyer-tenant", listing_id: "listing-a" }] });
    const response = await app.request("/v1/marketplace/listing-a/reviews", {
      method: "POST", headers: await signedHeaders(), body: JSON.stringify({ rating: 3 }),
    }, env(state));
    expect(response.status).toBe(201);
  });

  it("keeps one review per tenant and listing and rejects ratings outside 1 to 5", async () => {
    const state = freshState([await certifiedListing()], { forks: [{ id: "fork-a", tenant_id: "buyer-tenant", listing_id: "listing-a" }] });
    for (const rating of [2, 4]) {
      const response = await app.request("/v1/marketplace/listing-a/reviews", {
        method: "POST", headers: await signedHeaders(), body: JSON.stringify({ rating }),
      }, env(state));
      expect(response.status).toBe(201);
    }
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]!.rating).toBe(4);
    for (const rating of [0, 6]) {
      const response = await app.request("/v1/marketplace/listing-a/reviews", {
        method: "POST", headers: await signedHeaders(), body: JSON.stringify({ rating }),
      }, env(state));
      expect(response.status).toBe(400);
    }
  });

  it("shows the stored reviewer name on the public review list instead of a fixed label", async () => {
    const state = freshState([await certifiedListing()], { reviews: [{ id: "review-a", listing_id: "listing-a", tenant_id: "buyer-tenant",
      reviewer_name: "Dana R.", rating: 4, body: "works", created_at: "2026-12-01T00:00:00.000Z" }] });
    const response = await app.request("/v1/marketplace/listing-a/reviews", {}, env(state));
    expect(response.status).toBe(200);
    const listQuery = state.queries.find(query => query.sql.includes("FROM marketplace_reviews WHERE listing_id"));
    expect(listQuery?.sql).toContain("reviewer_name");
    expect(listQuery?.sql).not.toContain("'Member' AS author_name");
  });
});
