import { describe, expect, it } from "vitest";
import { mintInternalToken, verifyInternalToken } from "@naelao/http";
import worker from "./index.js";
import { qaKnowledgeIdempotencyKey, qaKnowledgeTitle, qaSeedKnowledgeDocuments, qaUnseedKnowledgeDocuments } from "./qa-seed-documents.js";

const SECRET = "platform-secret";
const QA = "qa-secret";

function fakeDb({ qaLab = true, spaceActive = true } = {}) {
  const docs = new Map<string, { id: string; title: string; tenant_id: string; space_id: string; status: string }>();
  const db = {
    docs,
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: async () => {
          if (sql.includes("FROM orgs")) return qaLab && args[0] === "tenant-1" ? { enabled: 1 } : null;
          if (sql.includes("FROM spaces")) return spaceActive && args[0] === "space-1" && args[1] === "tenant-1" ? { id: "space-1" } : null;
          if (sql.includes("FROM kb_documents") && sql.includes("title=?")) {
            return [...docs.values()].find((d) => d.tenant_id === args[0] && d.space_id === args[1] && d.title === args[2]) ?? null;
          }
          return null;
        },
        all: async () => {
          const [tenant, space, length, marker] = args as [string, string, number, string];
          return { results: [...docs.values()].filter((d) => d.tenant_id === tenant && d.space_id === space
            && d.title.slice(0, length) === marker && d.status !== "deleting").map(({ id }) => ({ id })) };
        },
      }),
    }),
  };
  return db;
}

function productRouter(db: ReturnType<typeof fakeDb>) {
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> | null; tokenOk: boolean }> = [];
  const byKey = new Map<string, string>();
  const dispatch = async (request: Request) => {
    const url = new URL(request.url);
    const tokenOk = await verifyInternalToken(request.headers.get("x-naelao-internal-token") ?? undefined, "tenant-1", SECRET);
    const body = request.method === "POST" ? await request.json() as Record<string, unknown> : null;
    calls.push({ method: request.method, path: url.pathname, body, tokenOk });
    if (request.method === "POST") {
      if (String(body?.content).includes("refuse")) return Response.json({ error_code: "content_policy" }, { status: 422 });
      const key = String(body?.idempotency_key);
      const id = byKey.get(key) ?? `doc-${byKey.size + 1}`;
      byKey.set(key, id);
      db.docs.set(id, { id, title: String(body?.title), tenant_id: "tenant-1", space_id: "space-1", status: "processing" });
      return Response.json({ id, status: "processing" }, { status: 202 });
    }
    const id = url.pathname.split("/").at(-1)!;
    const doc = db.docs.get(id);
    if (doc) { doc.status = "deleting"; doc.title = "Deleted document"; }
    return new Response(null, { status: 204 });
  };
  return { calls, dispatch };
}

async function qaRequest(path: string, body: unknown, { tenant = "tenant-1", qaSecret = QA } = {}) {
  return new Request(`https://knowledge-worker${path}`, { method: "POST", body: JSON.stringify(body), headers: {
    "content-type": "application/json", "x-naelao-tenant-id": tenant,
    "x-naelao-internal-token": await mintInternalToken(SECRET, tenant), "x-naelao-qa-seed-secret": qaSecret } });
}

const env = (db: ReturnType<typeof fakeDb>, overrides: Record<string, string> = {}) => ({
  ENVIRONMENT: "staging", PLATFORM_SECRET: SECRET, PLATFORM_DB: db as unknown as D1Database, QA_SEED_ENABLED: "true", QA_SEED_SECRET: QA, ...overrides });

const batch = { space_id: "space-1", seed_batch_id: "kb_batch-1", rows: [
  { row_id: "r1", title: "Refund policy", content: "Refunds within 30 days." },
  { row_id: "r2", title: "Shipping", content: "Ships in 2 days." },
] };

describe("staging QA Knowledge bulk seed", () => {
  it("writes every row through the product create route with a stable idempotency key and replays without duplicates", async () => {
    const db = fakeDb();
    const router = productRouter(db);
    const first = await qaSeedKnowledgeDocuments(await qaRequest("/internal/qa/seed/kb-documents", batch), env(db), router.dispatch);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ seed_batch_id: "kb_batch-1", inserted: 2, reconciled: 0 });
    expect(router.calls.map((c) => [c.method, c.path, c.tokenOk])).toEqual([
      ["POST", "/spaces/space-1/kb/documents", true], ["POST", "/spaces/space-1/kb/documents", true]]);
    expect(router.calls[0]!.body).toEqual({ title: "[qa:kb_batch-1] Refund policy", content: "Refunds within 30 days.", content_type: "text",
      idempotency_key: await qaKnowledgeIdempotencyKey("tenant-1", "space-1", "kb_batch-1", "r1") });
    expect(String(router.calls[0]!.body!.idempotency_key)).toMatch(/^qa[a-f0-9]{62}$/);

    const replay = await qaSeedKnowledgeDocuments(await qaRequest("/internal/qa/seed/kb-documents", batch), env(db), router.dispatch);
    expect(await replay.json()).toMatchObject({ inserted: 0, reconciled: 2 });
    expect(db.docs.size).toBe(2);
  });

  it("unseeds exactly its own batch through the product delete route, and an empty replay deletes nothing", async () => {
    const db = fakeDb();
    db.docs.set("other", { id: "other", title: qaKnowledgeTitle("kb-batch-1", "Lookalike"), tenant_id: "tenant-1", space_id: "space-1", status: "indexed" });
    const router = productRouter(db);
    await qaSeedKnowledgeDocuments(await qaRequest("/internal/qa/seed/kb-documents", batch), env(db), router.dispatch);
    const unseed = await qaUnseedKnowledgeDocuments(await qaRequest("/internal/qa/unseed/kb-documents",
      { space_id: "space-1", seed_batch_id: "kb_batch-1" }), env(db), router.dispatch);
    expect(await unseed.json()).toEqual({ seed_batch_id: "kb_batch-1", deleted: 2, pending: 0 });
    expect(router.calls.filter((c) => c.method === "DELETE").map((c) => c.path).sort())
      .toEqual(["/spaces/space-1/kb/documents/doc-1", "/spaces/space-1/kb/documents/doc-2"]);
    expect(db.docs.get("other")!.status).toBe("indexed");
    const empty = await qaUnseedKnowledgeDocuments(await qaRequest("/internal/qa/unseed/kb-documents",
      { space_id: "space-1", seed_batch_id: "kb_batch-1" }), env(db), router.dispatch);
    expect(await empty.json()).toEqual({ seed_batch_id: "kb_batch-1", deleted: 0, pending: 0 });
  });

  it("stops at the first product refusal and reports what was written", async () => {
    const db = fakeDb();
    const router = productRouter(db);
    const response = await qaSeedKnowledgeDocuments(await qaRequest("/internal/qa/seed/kb-documents", { ...batch,
      rows: [batch.rows[0], { row_id: "r9", title: "Bad", content: "please refuse" }, batch.rows[1]] }), env(db), router.dispatch);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "qa_seed_product_write_refused", row_id: "r9", status: 422,
      product_error_code: "content_policy", inserted: 1 });
    expect(router.calls).toHaveLength(2);
  });

  it("fails closed without every gate and rejects malformed batches before any write", async () => {
    const cases: Array<[string, Parameters<typeof env>[1], Parameters<typeof fakeDb>[0], Parameters<typeof qaRequest>[2]]> = [
      ["production", { ENVIRONMENT: "production" }, {}, {}],
      ["flag off", { QA_SEED_ENABLED: "false" }, {}, {}],
      ["no secret configured", { QA_SEED_SECRET: "" }, {}, {}],
      ["wrong secret", {}, {}, { qaSecret: "nope" }],
      ["not a QA lab org", {}, { qaLab: false }, {}],
      ["inactive Space", {}, { spaceActive: false }, {}],
    ];
    for (const [, overrides, dbOptions, requestOptions] of cases) {
      const db = fakeDb(dbOptions);
      const router = productRouter(db);
      const response = await qaSeedKnowledgeDocuments(await qaRequest("/internal/qa/seed/kb-documents", batch, requestOptions), env(db, overrides), router.dispatch);
      expect(response.status).toBe(404);
      expect(router.calls).toHaveLength(0);
    }
    const db = fakeDb();
    const router = productRouter(db);
    for (const bad of [{ ...batch, seed_batch_id: "../x" }, { ...batch, rows: [] },
      { ...batch, rows: [batch.rows[0], batch.rows[0]] }, { ...batch, rows: [{ row_id: "r1", title: "", content: "x" }] },
      { ...batch, rows: [{ row_id: "r1", title: "Big", content: "x".repeat(64 * 1024 + 1) }] }]) {
      const response = await qaSeedKnowledgeDocuments(await qaRequest("/internal/qa/seed/kb-documents", bad), env(db), router.dispatch);
      expect(response.status).toBe(400);
    }
    expect(router.calls).toHaveLength(0);
  });

  it("is registered on the Knowledge worker and refuses outside staging", async () => {
    const db = fakeDb();
    const response = await worker.fetch(await qaRequest("/internal/qa/seed/kb-documents", batch),
      env(db, { ENVIRONMENT: "production" }) as never, { waitUntil() {}, passThroughOnException() {} } as never);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error_code: "not_found" });
  });
});
