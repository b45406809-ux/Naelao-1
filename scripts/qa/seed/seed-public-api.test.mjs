import assert from "node:assert/strict";
import test from "node:test";
import { createPublicApiClient, resolveApiBaseUrl, seedFreshSpace, unseedFreshSpace } from "./seed-public-api.mjs";

test("public seed API only accepts staging or loopback targets", () => {
  assert.equal(resolveApiBaseUrl(undefined), "http://127.0.0.1:8787");
  assert.equal(resolveApiBaseUrl("https://api.staging.naelao.com"), "https://api.staging.naelao.com");
  for (const url of ["https://api.naelao.com", "https://attacker.example", "http://api.staging.naelao.com", "https://api.staging.naelao.com/path"]) {
    assert.throws(() => resolveApiBaseUrl(url), /qa_seed_api_host_not_allowed/);
  }
});

test("fresh Space seed is idempotent by stable batch name", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/end-users/login")) return Response.json({ end_user_id: "user-1", session_token: "nps_test" });
    if (String(url).endsWith("/my-spaces")) return Response.json({ data: [{ id: "space-1", name: "NAELAO QA batch-1", space_status: "active" }] });
    throw new Error("unexpected request");
  };
  const client = createPublicApiClient({ baseUrl: "http://127.0.0.1:8787", productId: "product-1", fetcher });
  await client.login("qa@example.test", "secret");
  const seeded = await seedFreshSpace({ client, batchId: "batch-1" });
  assert.equal(seeded.created, false);
  assert.equal(seeded.space.id, "space-1");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.get("authorization"), null);
  assert.equal(calls[1].init.headers.get("authorization"), "Bearer nps_test");
});

test("lost create response is reconciled without replaying the POST", async () => {
  const calls = [];
  const client = {
    async listSpaces() {
      calls.push("list");
      return calls.length === 1 ? [] : [{ id: "space-2", name: "NAELAO QA batch-2", space_status: "active" }];
    },
    async createSpace() { calls.push("create"); throw new Error("qa_seed_request_outcome_unknown"); },
  };
  const result = await seedFreshSpace({ client, batchId: "batch-2" });
  assert.equal(result.reconciled, true);
  assert.deepEqual(calls, ["list", "create", "list"]);
});

test("unseed deletes only the exact batch-labelled Space", async () => {
  const deleted = [];
  const client = {
    async listSpaces() { return [{ id: "space-3", name: "NAELAO QA batch-3", space_status: "active" }, { id: "real", name: "Customer Space" }]; },
    async deleteSpace(id) { deleted.push(id); },
  };
  const result = await unseedFreshSpace({ client, batchId: "batch-3" });
  assert.deepEqual(result, { deleted: true, spaceId: "space-3" });
  assert.deepEqual(deleted, ["space-3"]);
});

test("Space cleanup uses the root public Space route and never follows redirects", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/end-users/login")) return Response.json({ end_user_id: "user-4", session_token: "nps_test" });
    return Response.json({ deleted: true });
  };
  const client = createPublicApiClient({ baseUrl: "http://127.0.0.1:8787", productId: "product-4", fetcher });
  await client.login("qa@example.test", "secret");
  await client.deleteSpace("space-4");
  assert.equal(new URL(calls[1].url).pathname, "/v1/spaces/space-4");
  assert.equal(calls[1].init.method, "DELETE");
  assert.equal(calls[1].init.redirect, "error");
});
