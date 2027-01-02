import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import knowledgeWorker from "../../workers/knowledge/src/index.js";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

// WS-4: kb_documents was space-scoped only — a customer-bot project couldn't carry its own
// document KB isolated from the rest of the space. project_id IS NULL remains the pre-existing
// default (space-wide); an explicit project_id isolates a document to that project's own KB,
// both in D1 (list/filter) and in Vectorize (search never mixes project-scoped and space-wide
// results, or one project's results into another's).

const SECRET = "test-platform-secret";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

const SPACES_TABLE_SQL = `
  CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', suspension_reason TEXT, config_json TEXT NOT NULL DEFAULT '{}', created_by TEXT);
  CREATE TABLE products (id TEXT PRIMARY KEY, tenant_id TEXT); CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT);
  CREATE TABLE product_user_subscriptions (product_id TEXT, end_user_id TEXT, plan_tier TEXT, status TEXT, current_period_end TEXT);
  CREATE TABLE orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', owner_id TEXT NOT NULL DEFAULT '', plan_tier TEXT NOT NULL DEFAULT 'free', status TEXT NOT NULL DEFAULT 'active', suspension_reason TEXT);
`;
const KB_DOCUMENTS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0006_kb_documents.sql"), "utf8");
const KB_PROJECT_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0051_kb_documents_project.sql"), "utf8");
const KB_SECURITY_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0074_items_45_87_security_models.sql"), "utf8");
const KB_DELETION_TOMBSTONES_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0228_kb_document_deletion_tombstones.sql"), "utf8");
const KB_SEMANTIC_CACHE_CLEANUP_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0232_semantic_cache_cleanup_operations.sql"), "utf8");
const GDPR_REQUESTS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0025_gdpr_requests.sql"), "utf8");
const KB_EXTERNAL_PUBLICATIONS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0104_kb_external_publications.sql"), "utf8");
const KB_PUBLICATION_REVISIONS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0265_knowledge_publication_revisions.sql"), "utf8");
const KB_ARCHIVE_ACL_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0259_kb_archive_acl_source.sql"), "utf8");
const KB_SOURCE_PREVIEW_LINEAGE_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0263_knowledge_pdf_preview_lineage.sql"), "utf8");
const KB_INGESTION_IDEMPOTENCY_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0264_knowledge_ingestion_idempotency.sql"), "utf8");
const WEBSITE_CONNECTIONS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0129_website_connections.sql"), "utf8");
const KB_SOURCE_LINEAGE_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0270_knowledge_source_lineage.sql"), "utf8");
const WEBSITE_SOURCE_GRANTS_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0271_website_knowledge_source_grants.sql"), "utf8");
const WEBSITE_REFRESH_LEDGER_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0272_website_source_refresh_ledger.sql"), "utf8");
const WEBSITE_REFRESH_SCHEDULE_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0275_website_refresh_schedule_opt_in.sql"), "utf8");
const KB_EMBEDDING_MODEL_MIGRATION = readFileSync(join(__dirname, "../../infra/migrations/0362_kb_embedding_model.sql"), "utf8");

let originalFetch: typeof fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => { throw new Error(`Unexpected external fetch in synthetic KB fixture: ${String(input)}`); };
});
afterEach(() => { globalThis.fetch = originalFetch; });

function makeEnv() {
  const fakeDb = createFakeD1([SPACES_TABLE_SQL, KB_DOCUMENTS_MIGRATION, KB_PROJECT_MIGRATION, KB_SECURITY_MIGRATION,
    KB_EXTERNAL_PUBLICATIONS_MIGRATION, KB_PUBLICATION_REVISIONS_MIGRATION, GDPR_REQUESTS_MIGRATION,
    KB_DELETION_TOMBSTONES_MIGRATION,
    KB_SEMANTIC_CACHE_CLEANUP_MIGRATION,
    KB_ARCHIVE_ACL_MIGRATION, KB_SOURCE_PREVIEW_LINEAGE_MIGRATION,
    KB_INGESTION_IDEMPOTENCY_MIGRATION,
    WEBSITE_CONNECTIONS_MIGRATION, KB_SOURCE_LINEAGE_MIGRATION, WEBSITE_SOURCE_GRANTS_MIGRATION,
    WEBSITE_REFRESH_LEDGER_MIGRATION, WEBSITE_REFRESH_SCHEDULE_MIGRATION, KB_EMBEDDING_MODEL_MIGRATION]);
  fakeDb.db.exec(`INSERT INTO spaces (id, tenant_id, status) VALUES ('space-1', 'tenant-1', 'active')`);
  fakeDb.db.exec(`INSERT INTO orgs (id, status) VALUES ('tenant-1', 'active')`);
  for (const projectId of ["proj-1", "proj-a", "proj-b"]) {
    fakeDb.db.exec(`INSERT INTO project_access (tenant_id, space_id, project_id, user_id, role_rank, visibility) VALUES ('tenant-1', 'space-1', '${projectId}', 'builder', 50, 'private')`);
  }

  // In-memory fake Vectorize: query() filters by the SAME flat-metadata semantics the real
  // Vectorize index uses (all filter fields ANDed, top-level $eq only).
  const vectorStore = new Map<string, { values: number[]; metadata: Record<string, unknown> }>();
  const vectors = {
    async upsert(items: Array<{ id: string; values: number[]; metadata: Record<string, unknown> }>) {
      for (const item of items) vectorStore.set(item.id, { values: item.values, metadata: item.metadata });
    },
    async query(_vec: number[], opts: { filter?: Record<string, { $eq: unknown }>; topK: number }) {
      const filter = opts.filter ?? {};
      const matches = [...vectorStore.entries()]
        .filter(([, v]) => Object.entries(filter).every(([k, cond]) => v.metadata[k] === cond.$eq))
        .slice(0, opts.topK)
        .map(([id, v]) => ({ id, score: 0.9, metadata: v.metadata }));
      return { matches };
    },
    async deleteByIds(ids: string[]) {
      for (const id of ids) vectorStore.delete(id);
    },
  };

  const r2Store = new Map<string, string>();
  const bucket = {
    async put(key: string, value: string) { r2Store.set(key, value); },
    async get(key: string) {
      if (!r2Store.has(key)) return null;
      const text = r2Store.get(key)!;
      return { async text() { return text; } };
    },
    async list(opts: { prefix?: string }) {
      const prefix = opts.prefix ?? "";
      const objects = [...r2Store.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k }));
      return { objects, truncated: false };
    },
    async head(key: string) { return r2Store.has(key) ? ({ key } as R2Object) : null; },
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) r2Store.delete(key);
    },
  };

  const kv = { async get() { return null; }, async put() {}, async delete() {} };
  const semanticCacheVectors = { async query() { return { matches: [] }; }, async deleteByIds() {} };

  return {
    env: {
      PLATFORM_SECRET: SECRET,
      ENVIRONMENT: "test",
      PLATFORM_DB: fakeDb,
      KB_CACHE: kv,
      KB_VECTORS: vectors,
      SEMANTIC_CACHE_VECTORS: semanticCacheVectors,
      SEMANTIC_CACHE_KV: kv,
      KB_BUCKET: bucket,
      OPENROUTER_API_KEY: "synthetic-kb-isolation-key",
      OPENROUTER_FETCH: async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) !== "https://openrouter.ai/api/v1/embeddings" || init?.method !== "POST") {
          throw new Error(`Unexpected synthetic embedding request: ${String(input)}`);
        }
        const body = JSON.parse(String(init.body)) as { model?: string; input?: string[] };
        if (body.model !== "baai/bge-m3" || !Array.isArray(body.input)) {
          throw new Error("Unexpected model or input in synthetic embedding fixture");
        }
        return Response.json({ data: body.input.map((_, index) => ({ index, embedding: new Array(1024).fill(0.1) })) });
      },
    },
    r2Store,
  };
}

async function req(path: string, opts: { method?: string; body?: unknown } = {}): Promise<Request> {
  const token = await mintInternalToken(SECRET, "tenant-1");
  const headers: Record<string, string> = { "x-naelao-tenant-id": "tenant-1", "x-naelao-internal-token": token, "x-naelao-role": "owner", "x-naelao-user-id": "builder" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`https://knowledge.naelao.com${path}`, {
    method: opts.method ?? "GET",
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

describe("knowledge worker — per-project KB isolation (WS-4)", () => {
  it("a project-scoped document is invisible in the default (space-wide) list", async () => {
    const { env } = makeEnv();
    await knowledgeWorker.fetch(
      await req("/spaces/space-1/kb/documents", { method: "POST", body: { idempotency_key: "kb-project-isolation-0001", title: "Project Doc", content: "hello world", project_id: "proj-1" } }),
      env as never, execCtx
    );
    const listRes = await knowledgeWorker.fetch(await req("/spaces/space-1/kb/documents"), env as never, execCtx);
    const body = await listRes.json() as { data: unknown[]; count: number };
    expect(body.count).toBe(0);
  });

  it("a project-scoped document IS visible when listing that project", async () => {
    const { env } = makeEnv();
    await knowledgeWorker.fetch(
      await req("/spaces/space-1/kb/documents", { method: "POST", body: { idempotency_key: "kb-project-isolation-0002", title: "Project Doc", content: "hello world", project_id: "proj-1" } }),
      env as never, execCtx
    );
    const listRes = await knowledgeWorker.fetch(await req("/spaces/space-1/kb/documents?project_id=proj-1"), env as never, execCtx);
    const body = await listRes.json() as { data: Array<{ title: string }>; count: number };
    expect(body.count).toBe(1);
    expect(body.data[0]!.title).toBe("Project Doc");
  });

  it("two different projects' documents never mix in either project's own list", async () => {
    const { env } = makeEnv();
    await knowledgeWorker.fetch(
      await req("/spaces/space-1/kb/documents", { method: "POST", body: { idempotency_key: "kb-project-isolation-0003", title: "Proj A Doc", content: "content a", project_id: "proj-a" } }),
      env as never, execCtx
    );
    await knowledgeWorker.fetch(
      await req("/spaces/space-1/kb/documents", { method: "POST", body: { idempotency_key: "kb-project-isolation-0004", title: "Proj B Doc", content: "content b", project_id: "proj-b" } }),
      env as never, execCtx
    );
    const listA = await (await knowledgeWorker.fetch(await req("/spaces/space-1/kb/documents?project_id=proj-a"), env as never, execCtx)).json() as { data: Array<{ title: string }> };
    const listB = await (await knowledgeWorker.fetch(await req("/spaces/space-1/kb/documents?project_id=proj-b"), env as never, execCtx)).json() as { data: Array<{ title: string }> };
    expect(listA.data.map((d) => d.title)).toEqual(["Proj A Doc"]);
    expect(listB.data.map((d) => d.title)).toEqual(["Proj B Doc"]);
  });

  it("kb/search on a project never returns space-wide document chunks, and vice versa", async () => {
    const { env } = makeEnv();
    await knowledgeWorker.fetch(
      await req("/spaces/space-1/kb/documents", { method: "POST", body: { idempotency_key: "kb-project-isolation-0005", title: "Space-wide Doc", content: "general knowledge" } }),
      env as never, execCtx
    );
    await knowledgeWorker.fetch(
      await req("/spaces/space-1/kb/documents", { method: "POST", body: { idempotency_key: "kb-project-isolation-0006", title: "Project Doc", content: "project-specific knowledge", project_id: "proj-1" } }),
      env as never, execCtx
    );

    const spaceWideSearch = await (await knowledgeWorker.fetch(await req("/spaces/space-1/kb/search?q=knowledge"), env as never, execCtx)).json() as { data: Array<{ doc_id: string }> };
    const projectSearch = await (await knowledgeWorker.fetch(await req("/spaces/space-1/kb/search?q=knowledge&project_id=proj-1"), env as never, execCtx)).json() as { data: Array<{ doc_id: string }> };

    expect(spaceWideSearch.data.length).toBeGreaterThan(0);
    expect(projectSearch.data.length).toBeGreaterThan(0);
    const spaceWideDocIds = new Set(spaceWideSearch.data.map((r) => r.doc_id));
    const projectDocIds = new Set(projectSearch.data.map((r) => r.doc_id));
    expect([...spaceWideDocIds].some((id) => projectDocIds.has(id))).toBe(false);
  });

  it("deleting a project-scoped document removes its R2 chunks under the project's own prefix", async () => {
    const { env, r2Store } = makeEnv();
    const created = await (await knowledgeWorker.fetch(
      await req("/spaces/space-1/kb/documents", { method: "POST", body: { idempotency_key: "kb-project-isolation-0007", title: "Proj Doc", content: "some content", project_id: "proj-1" } }),
      env as never, execCtx
    )).json() as { id: string };

    const r2KeysBefore = [...r2Store.keys()];
    expect(r2KeysBefore.some((k) => k.startsWith(`kb/space-1/proj-1/${created.id}/`))).toBe(true);

    await knowledgeWorker.fetch(await req(`/spaces/space-1/kb/documents/${created.id}`, { method: "DELETE" }), env as never, execCtx);
    const r2KeysAfter = [...r2Store.keys()];
    expect(r2KeysAfter.some((k) => k.startsWith(`kb/space-1/proj-1/${created.id}/`))).toBe(false);
  });
});
