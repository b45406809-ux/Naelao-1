import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "tenant-lab", space = "space-lab", platformSecret = "artifact-platform-secret", qaSecret = "artifact-qa-secret";

function harness() {
  const db = createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY,status TEXT NOT NULL,qa_lab INTEGER NOT NULL DEFAULT 0)",
    "INSERT INTO orgs VALUES('tenant-lab','active',1)",
    "CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,status TEXT NOT NULL)",
    "INSERT INTO spaces VALUES('space-lab','tenant-lab','active')",
  ]);
  const objects = new Map<string, { bytes: Uint8Array; metadata: Record<string, string>; contentType: string }>();
  const bucket = {
    async put(key: string, value: Uint8Array, options: { customMetadata: Record<string, string>; httpMetadata: { contentType: string } }) {
      objects.set(key, { bytes: new Uint8Array(value), metadata: options.customMetadata, contentType: options.httpMetadata.contentType });
    },
    async get(key: string) {
      const row = objects.get(key);
      return row ? { customMetadata: row.metadata, async arrayBuffer() { return row.bytes.slice().buffer; } } : null;
    },
    async list({ prefix, limit, cursor, include }: { prefix: string; limit: number; cursor?: string; include?: string[] }) {
      expect(include).toContain("customMetadata");
      const all = [...objects].filter(([key]) => key.startsWith(prefix));
      const offset = cursor ? Number(cursor) : 0;
      const selected = all.slice(offset, offset + limit);
      const next = offset + selected.length;
      return { objects: selected.map(([key, row]) => ({ key, customMetadata: row.metadata })), truncated: next < all.length, cursor: next < all.length ? String(next) : undefined };
    },
    async delete(key: string) { objects.delete(key); },
  };
  const env = { ENVIRONMENT: "staging", QA_SEED_ENABLED: "true", QA_SEED_SECRET: qaSecret,
    PLATFORM_SECRET: platformSecret, PLATFORM_DB: db, ARTIFACT_BUCKET: bucket };
  const post = async (path: string, body: unknown, overrides: { tenant?: string; secret?: string; enabled?: string; environment?: string; token?: boolean } = {}) => {
    const tenantId = overrides.tenant ?? tenant;
    return worker.fetch(new Request(`https://artifact.test${path}`, { method: "POST", headers: {
      "content-type": "application/json", "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": overrides.token === false ? "invalid" : await mintInternalToken(platformSecret, tenantId),
      "x-naelao-qa-seed-secret": overrides.secret ?? qaSecret,
    }, body: JSON.stringify(body) }), { ...env, ...(overrides.enabled ? { QA_SEED_ENABLED: overrides.enabled } : {}),
      ...(overrides.environment ? { ENVIRONMENT: overrides.environment } : {}) } as never, {} as never);
  };
  return { db, objects, post };
}

const batch = { space_id: space, seed_batch_id: "artifact-batch-a", rows: [
  { row_id: "file-a", filename: "fixture-a.txt", content: "synthetic A" },
  { row_id: "file-b", filename: "fixture-b.txt", content: "synthetic B" },
] };

describe("staging QA artifact seeding", () => {
  it("requires staging, both credentials, an active qa_lab tenant and active Space", async () => {
    const h = harness();
    for (const response of [
      await h.post("/internal/qa/seed/artifacts", batch, { token: false }),
      await h.post("/internal/qa/seed/artifacts", batch, { secret: "wrong" }),
      await h.post("/internal/qa/seed/artifacts", batch, { enabled: "false" }),
      await h.post("/internal/qa/seed/artifacts", batch, { environment: "production" }),
      await h.post("/internal/qa/seed/artifacts", batch, { tenant: "other-tenant" }),
    ]) expect(response.status).toBe(404);
    expect(h.objects.size).toBe(0);
  });

  it("writes deterministic bounded artifacts, reconciles exact retries and removes only the batch", async () => {
    const h = harness();
    await expect((await h.post("/internal/qa/seed/artifacts", batch)).json()).resolves.toMatchObject({ inserted: 2, reconciled: 0 });
    await expect((await h.post("/internal/qa/seed/artifacts", batch)).json()).resolves.toMatchObject({ inserted: 0, reconciled: 2 });
    await h.post("/internal/qa/seed/artifacts", { ...batch, seed_batch_id: "artifact-batch-b" });
    const conflict = await h.post("/internal/qa/seed/artifacts", { ...batch, rows: [{ ...batch.rows[0], content: "changed" }] });
    expect(conflict.status).toBe(409);
    await expect((await h.post("/internal/qa/unseed/artifacts", { space_id: space, seed_batch_id: "artifact-batch-a" })).json())
      .resolves.toEqual({ seed_batch_id: "artifact-batch-a", deleted: 2 });
    expect(h.objects.size).toBe(2);
  });

  it("rejects duplicate names, unsafe filenames and oversized batches before writing", async () => {
    const h = harness();
    const duplicate = await h.post("/internal/qa/seed/artifacts", { ...batch, rows: [batch.rows[0]!, { ...batch.rows[1]!, filename: batch.rows[0]!.filename }] });
    const unsafe = await h.post("/internal/qa/seed/artifacts", { ...batch, rows: [{ ...batch.rows[0]!, filename: "../private.txt" }] });
    const tooLarge = await h.post("/internal/qa/seed/artifacts", { ...batch, rows: [{ ...batch.rows[0]!, content: "x".repeat(5 * 1024 * 1024 + 1) }] });
    expect(duplicate.status).toBe(400);
    expect(unsafe.status).toBe(400);
    expect(tooLarge.status).toBe(413);
    expect(h.objects.size).toBe(0);
  });
});
