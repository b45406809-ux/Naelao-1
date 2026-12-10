/** Isolated browser API bridge. It proxies an allowlist to the local Wrangler Router and
 * supplies fixtures only for ancillary UI routes outside this journey. It never connects to a
 * production Space or user account. */
import { createServer } from "node:http";
import { rateLimitTestIp } from "./rate-limit-test-ip.mjs";

const realSpaceBackend = process.env.NAELAO_REAL_SPACE_BACKEND;
if (!realSpaceBackend) throw new Error("NAELAO_REAL_SPACE_BACKEND is required for browser acceptance");

if (realSpaceBackend) {
  const seeded = await fetch(`${realSpaceBackend}/__test/browser/bootstrap`, { method: "POST" });
  const fixture = await seeded.json().catch(() => null);
  if (!seeded.ok || !fixture?.spaceId) throw new Error(`Could not seed local SpaceDO browser fixture: ${seeded.status} ${JSON.stringify(fixture)}`);
}

const qaSeeded = await fetch(`${realSpaceBackend}/__test/browser/qa-bootstrap`, { method: "POST" });
const qaFixture = await qaSeeded.json().catch(() => null);
if (!qaSeeded.ok || !qaFixture?.spaceId || !qaFixture?.productSlug || !qaFixture.tenantId.startsWith("qa-"))
  throw new Error(`Could not seed disposable local QA tenant: ${qaSeeded.status} ${JSON.stringify(qaFixture)}`);

function json(response, status = 200, body = {}) {
  response.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers":
      "authorization,content-type,x-naelao-end-user-id,x-naelao-test-client",
  });
  response.end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1:8787");
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers":
        "authorization,content-type,x-naelao-end-user-id,x-naelao-test-client",
    });
    response.end();
    return;
  }
  const path = url.pathname;
  if (path === "/__health") return json(response, 200, { ok: true });
  if (path === "/__test/browser/qa-fixture" && request.method === "GET") return json(response, 200, qaFixture);
  if (["/__test/browser/verification-email", "/__test/browser/password-reset-email"].includes(path) && request.method === "GET") {
    const upstream = await fetch(`${realSpaceBackend}${path}${url.search}`);
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (path === "/__test/browser/space-invitation-email" && request.method === "GET") {
    const upstream = await fetch(`${realSpaceBackend}${path}${url.search}`);
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (path === "/__test/browser/qa-product-membership" && request.method === "POST") {
    const body = await readJson(request);
    const upstream = await fetch(`${realSpaceBackend}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (["/__test/browser/qa-delete-space", "/__test/browser/qa-erasure-start", "/__test/browser/qa-erasure-cancel"].includes(path) && request.method === "POST") {
    const body = await readJson(request);
    const upstream = await fetch(`${realSpaceBackend}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (["/__test/browser/qa-provisioning-mode", "/__test/browser/qa-remove-provisioning-intent"].includes(path) && request.method === "POST") {
    const body = await readJson(request);
    const upstream = await fetch(`${realSpaceBackend}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (path === "/__test/browser/qa-provisioning-messages" && request.method === "GET") {
    const upstream = await fetch(`${realSpaceBackend}${path}${url.search}`);
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (path === "/__test/browser/expire-password-reset" && request.method === "POST") {
    const body = await readJson(request);
    const upstream = await fetch(`${realSpaceBackend}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (path === "/__test/browser/builder-reset-email" && request.method === "GET") {
    const upstream = await fetch(`${realSpaceBackend}${path}${url.search}`);
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (path === "/__test/browser/expire-builder-reset" && request.method === "POST") {
    const body = await readJson(request);
    const upstream = await fetch(`${realSpaceBackend}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "fixture_invalid_json" })));
  }
  if (/^\/v1\/auth\/(?:register|login|request-password-reset|reset-password)$/.test(path)) {
    const body = await readJson(request);
    const upstream = await fetch(`${realSpaceBackend}${path}`, {
      method: request.method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "auth_invalid_json" })));
  }
  const isProductRuntimeRoute = /^\/v1\/(?:products\/by-slug\/|desk-drop\/(?:session|logout)|spaces\/[^/]+\/(?:end-users\/(?:signup|login|logout|verify-email|resend-verification|request-password-reset|reset-password)|shell\/manifest|my-spaces|spaces|memberships|member-invitations(?:\/[^/]+(?:\/redeem)?)?|provisioning\/retry|business-role-options|my-business-roles|product-users\/me(?:\/active-space)?|projects(?:\/[^/]+)?|workspace-cleanup-status|agent-definitions(?:\/.*)?|threads(?:\/.*)?|sessions(?:\/.*)?))/.test(path);
  if (realSpaceBackend && isProductRuntimeRoute) {
    const headers = new Headers();
    for (const name of ["authorization", "x-naelao-end-user-id", "content-type", "origin"]) {
      const value = request.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    // The local Router rate limiter keys pre-auth requests by Cloudflare's edge IP header.
    // Isolate each browser test's bucket while keeping it deterministic across that test's UI
    // and API requests; the proxy never forwards this test-only key to the Router.
    headers.set("cf-connecting-ip", rateLimitTestIp(request.headers["x-naelao-test-client"]));
    const body = ["GET", "HEAD"].includes(request.method ?? "GET") ? undefined : await readJson(request);
    const upstream = await fetch(`${realSpaceBackend}${path}${url.search}`, {
      method: request.method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return json(response, upstream.status, await upstream.json().catch(() => ({ error_code: "router_invalid_json" })));
  }
  // Loopback-only STT fixture: verify the actual bytes on the wire rather than relying
  // on Playwright's per-engine Blob request introspection. No provider is ever called.
  if (request.method === "POST" && /^\/v1\/spaces\/[^/]+\/voice\/transcribe$/.test(path)) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > 128) return json(response, 413, { error_code: "unexpected_synthetic_audio_size" });
      chunks.push(chunk);
    }
    if (!Buffer.concat(chunks).equals(Buffer.from("synthetic audio"))
      || request.headers["content-type"] !== "audio/webm;codecs=opus"
      || !(Number(url.searchParams.get("duration_ms")) >= 400)) {
      return json(response, 400, { error_code: "invalid_synthetic_audio" });
    }
    return json(response, 200, { ok: true, text: "synthetic transcript", model: "synthetic", payer: "platform", seconds: 1 });
  }
  if (/^\/v1\/spaces\/[^/]+\/scheduled-jobs$/.test(path))
    return json(response, 200, { data: [] });
  if (/^\/v1\/spaces\/[^/]+\/project-steward\/reviews$/.test(path))
    return json(response, 200, { data: [] });
  if (/^\/v1\/spaces\/[^/]+\/sessions\/inbox\/approvals$/.test(path))
    return json(response, 200, { approvals: [] });
  return json(response, 404, { error_code: "fixture_route_not_found", path });
});

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 16_384) throw new Error("browser fixture request exceeded the body limit");
  }
  return JSON.parse(body || "{}");
}

server.listen(8787, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
process.on("SIGINT", () => server.close(() => process.exit(0)));
