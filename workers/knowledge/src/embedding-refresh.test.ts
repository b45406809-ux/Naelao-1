import { createRequire } from "node:module";
import type { DatabaseSync as Database } from "node:sqlite";
import { DEFAULT_EMBED_MODEL } from "@naelao/rag";
import { describe, expect, it } from "vitest";
import { refreshKnowledgeEmbeddings } from "./embedding-refresh.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof Database };

function setup(options: { fail?: string } = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE kb_documents (id TEXT PRIMARY KEY, tenant_id TEXT, space_id TEXT, status TEXT, embedding_model TEXT);
    CREATE TABLE kb_chunks (id TEXT PRIMARY KEY, tenant_id TEXT, document_id TEXT, chunk_index INTEGER, content TEXT, deleted_at TEXT);
    CREATE TABLE kb_document_deletion_operations (document_id TEXT);
    CREATE TABLE kb_document_mutation_leases (document_id TEXT PRIMARY KEY, tenant_id TEXT, space_id TEXT, lease_token TEXT, lease_until TEXT, created_at TEXT);`);
  const vectors = new Map<string, VectorizeVector>();
  const embedded: string[] = [];
  const add = (id: string, chunks: number, model: string | null, status = "indexed") => {
    sql.prepare("INSERT INTO kb_documents VALUES (?,?,?,?,?)").run(id, "t", "s", status, model);
    for (let i = 0; i < chunks; i++) {
      sql.prepare("INSERT INTO kb_chunks VALUES (?,'t',?,?,?,NULL)").run(`${id}_chunk_${i}`, id, i, `${id} text ${i}`);
      vectors.set(`${id}_chunk_${i}`, { id: `${id}_chunk_${i}`, values: [0], metadata: { doc_id: id, access_mask: 6 } });
    }
  };
  const db = { prepare: (text: string) => ({ bind: (...args: unknown[]) => ({
    all: async () => ({ results: sql.prepare(text).all(...args) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(text).run(...args).changes) } }),
  }) }) } as unknown as D1Database;
  const index = {
    getByIds: async (ids: string[]) => { expect(ids.length).toBeLessThanOrEqual(20); return ids.flatMap((id) => vectors.get(id) ?? []); },
    upsert: async (rows: VectorizeVector[]) => { for (const row of rows) vectors.set(row.id, row); return {} as never; },
  } as unknown as Pick<VectorizeIndex, "getByIds" | "upsert">;
  const client = { apiKey: "k", fetch: (async (_url: unknown, init?: RequestInit) => {
    const { model, input } = JSON.parse(String(init?.body)) as { model: string; input: string[] };
    expect(`openrouter/${model}`).toBe(DEFAULT_EMBED_MODEL);
    if (options.fail && input[0]!.startsWith(options.fail)) return new Response("", { status: 500 });
    embedded.push(...input);
    return Response.json({ data: input.map((_, i) => ({ index: i, embedding: [9] })) });
  }) as unknown as typeof fetch };
  const model = (id: string) => sql.prepare("SELECT embedding_model FROM kb_documents WHERE id=?").get(id)?.["embedding_model"];
  return { sql, vectors, embedded, add, model, run: () => refreshKnowledgeEmbeddings(db, index, client) };
}

describe("re-embedding documents after the model changes", () => {
  it("re-embeds old documents once, keeps access metadata, and leaves current and unfinished ones alone", async () => {
    const t = setup();
    t.add("old", 45, null); t.add("older", 1, "openrouter/baai/bge-large-en-v1.5"); t.add("new", 1, DEFAULT_EMBED_MODEL); t.add("busy", 1, null, "processing");
    expect(await t.run()).toEqual({ refreshed: 2, failed: 0 });
    expect(t.embedded).toHaveLength(46);
    expect(t.vectors.get("old_chunk_44")).toEqual({ id: "old_chunk_44", values: [9], metadata: { doc_id: "old", access_mask: 6 } });
    expect(t.vectors.get("new_chunk_0")!.values).toEqual([0]);
    expect(t.model("busy")).toBeNull();
    expect(await t.run()).toEqual({ refreshed: 0, failed: 0 });
  });

  it("retries a failed document later without holding up the others", async () => {
    const t = setup({ fail: "bad" });
    t.add("bad", 1, null); t.add("good", 1, null);
    expect(await t.run()).toEqual({ refreshed: 1, failed: 1 });
    expect(t.model("bad")).toBeNull();
    expect(t.model("good")).toBe(DEFAULT_EMBED_MODEL);
    expect(t.sql.prepare("SELECT COUNT(*) AS n FROM kb_document_mutation_leases").get()?.["n"]).toBe(0);
  });

  it("waits for a document someone is changing, and never invents access metadata", async () => {
    const t = setup();
    t.add("held", 1, null); t.add("lost", 1, null); t.vectors.delete("lost_chunk_0");
    t.sql.prepare("INSERT INTO kb_document_mutation_leases VALUES ('held','t','s','x','2999-01-01T00:00:00.000Z','')").run();
    await t.run();
    expect(t.model("held")).toBeNull();
    expect(t.vectors.has("lost_chunk_0")).toBe(false);
  });
});
