import type { Page } from "@playwright/test";

// Shared by the page smoke (D22.M3.1) and the axe sweep (D22.W3): the four apps' addresses, and answers for the
// API calls of pages that are loaded without a backend.

export const SLUG = "launchpad-e2e";
export const SHELL = process.env.NAELAO_SHELL_URL ?? "http://127.0.0.1:3100";
export const DASHBOARD = "http://127.0.0.1:3000";
export const PORTAL = "http://127.0.0.1:3001";
export const MARKET = "http://127.0.0.1:3002";
const API = /^http:\/\/(127\.0\.0\.1|localhost):8787\//;

const listing = {
  id: "smoke-listing", space_type_id: "t", name: "Smoke listing", description: "d", category: "sales",
  pricing: "free", pricing_model: "fixed_license", price_cents: 0, tags: [], author_name: "A",
  install_count: 0, avg_rating: 0, rating_count: 0, published_at: "2026-01-01T00:00:00Z",
};

export async function stubApi(page: Page) {
  await page.route(API, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/v1/, "");
    let body: unknown = { data: [] };
    if (path === "/health/dependencies") body = { ok: true, services: [] };
    else if (path === "/platform/plan-classes") body = { classes: [], can_edit: false };
    else if (path === "/platform/partners") body = { partners: [] };
    else if (path === "/platform/partner-releases") body = { releases: [], live: [] };
    else if (path === "/billing/subscription") body = { plan_tier: "free", status: "active", current_period_end: null };
    else if (path === "/auth/2fa/status") body = { enabled: false };
    else if (/^\/spaces\/[^/]+\/credentials$/.test(path)) body = { credentials: [] };
    else if (/^\/spaces\/[^/]+\/llm-byok(\/models)?$/.test(path)) body = { providers: [], models: [] };
    else if (path === "/marketplace") body = { data: [listing], meta: { total: 1, page: 1, per_page: 12 } };
    else if (/^\/marketplace\/[^/]+$/.test(path)) body = listing;
    await route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }, json: body });
  });
}

export async function signInDashboard(page: Page) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const token = `${part({ alg: "HS256" })}.${part({ sub: "u", tid: "qa-smoke", email: "smoke@example.test", role: "owner", scopes: [], iat: now, exp: now + 3600, jti: "j" })}.sig`;
  await page.addInitScript((value) => localStorage.setItem("naelao_token", value), token);
}
