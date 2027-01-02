// Migration 0394: a knowledge collection id is unique within a Space, not across the whole platform.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mintInternalToken } from "@naelao/http";
import { describe, expect, it } from "vitest";
import worker from "../../workers/knowledge/src/index.js";

const sql = (file: string) => readFileSync(join(__dirname, "../../infra/migrations", file), "utf8");
const before = ["0104_kb_external_publications.sql", "0265_knowledge_publication_revisions.sql", "0268_knowledge_publication_archive.sql",
  "0269_knowledge_publication_audit_and_tombstones.sql"];

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(`CREATE TABLE spaces (id TEXT, tenant_id TEXT);
    CREATE TABLE kb_documents (id TEXT PRIMARY KEY, tenant_id TEXT, space_id TEXT, project_id TEXT, status TEXT DEFAULT 'indexed',
      source_state TEXT DEFAULT 'current', source_adapter TEXT DEFAULT 'manual', source_connection_ref TEXT);
    CREATE TABLE website_connections (id TEXT, tenant_id TEXT, space_id TEXT, project_id TEXT, status TEXT);`);
  for (const file of before) db.exec(sql(file));
  for (const space of ["a", "b"]) db.exec(`INSERT INTO spaces VALUES('${space}','tenant-1');
    INSERT INTO kb_documents(id,tenant_id,space_id,project_id) VALUES('doc-${space}','tenant-1','${space}','project-${space}')`);
  db.exec(`INSERT INTO kb_external_publications(id,tenant_id,space_id,project_id,name,created_by,created_at,updated_at,revision,archived_at)
      VALUES('old','tenant-1','a','project-a','Old','u','t','t',3,NULL);
    INSERT INTO kb_external_publication_documents VALUES('old','tenant-1','a','project-a','doc-a','t',3);
    INSERT INTO kb_external_publication_tombstones VALUES('gone','tenant-1','a','project-a',2,'u','t');`);
  db.exec(sql("0394_knowledge_publication_ids_per_space.sql"));
  return db;
}

// The few D1 calls the publish route makes, over the real tables. The project-access reads are answered directly.
function d1(db: DatabaseSync) {
  const prepare = (text: string) => ({ bind: (...args: never[]) => ({
    first: async () => text.includes("FROM spaces") ? { id: "space" } : text.includes("project_access") ? { visibility: "private", role_rank: 50 }
      : db.prepare(text).get(...args) ?? null,
    all: async () => ({ results: db.prepare(text).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(text).run(...args).changes) } }),
  }) });
  return { prepare, batch: async (statements: Array<{ run(): Promise<unknown> }>) => Promise.all(statements.map((one) => one.run())) };
}

async function publish(db: DatabaseSync, space: string, id: string, revision: number, project = `project-${space}`) {
  const response = await worker.fetch(new Request(`https://knowledge/spaces/${space}/kb/projects/${project}/external-publications/${id}`, {
    method: "PUT", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-role": "owner",
      "x-naelao-user-id": "u", "x-naelao-internal-token": await mintInternalToken("secret", "tenant-1") },
    body: JSON.stringify({ name: "Support", document_ids: project === `project-${space}` ? [`doc-${space}`] : [], expected_revision: revision }),
  }), { ENVIRONMENT: "test", PLATFORM_SECRET: "secret", PLATFORM_DB: d1(db) } as never, {} as ExecutionContext);
  return response.status;
}

const rows = (db: DatabaseSync, space: string) => db.prepare(
  "SELECT publication_id,document_id,publication_revision FROM kb_external_publication_documents WHERE space_id=? ORDER BY publication_id").all(space).map((row) => ({ ...row }));

describe("knowledge collection ids", () => {
  it("keeps what was already published or deleted", () => {
    const db = database();
    expect(rows(db, "a")).toEqual([{ publication_id: "old", document_id: "doc-a", publication_revision: 3 }]);
    expect(db.prepare("SELECT revision FROM kb_external_publications WHERE id='old'").get()).toMatchObject({ revision: 3 });
    expect(db.prepare("SELECT COUNT(*) n FROM kb_external_publication_tombstones").get()).toMatchObject({ n: 1 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("lets every Space use the same id, each with only its own documents", async () => {
    const db = database();
    expect(await publish(db, "a", "support_articles", 0)).toBe(200);
    expect(await publish(db, "b", "support_articles", 0)).toBe(200);
    expect(await publish(db, "b", "support_articles", 1)).toBe(200);
    expect(rows(db, "a").at(-1)).toEqual({ publication_id: "support_articles", document_id: "doc-a", publication_revision: 1 });
    expect(rows(db, "b")).toEqual([{ publication_id: "support_articles", document_id: "doc-b", publication_revision: 2 }]);
    // Another Space's live or deleted id says nothing here and blocks nothing.
    expect(await publish(db, "b", "old", 0)).toBe(200);
    expect(await publish(db, "b", "gone", 0)).toBe(200);
    expect(rows(db, "a")).toContainEqual({ publication_id: "old", document_id: "doc-a", publication_revision: 3 });
  });

  it("still keeps ids one per Space, and deleted ids retired", async () => {
    const db = database();
    expect(await publish(db, "a", "old", 0, "project-other")).toBe(404);
    expect(await publish(db, "a", "gone", 0)).toBe(409);
    db.exec("DELETE FROM kb_external_publications WHERE space_id='a' AND id='old'");
    expect(rows(db, "a")).toEqual([]);
  });

  it("drops a document's membership when the document goes", () => {
    const db = database();
    db.exec("DELETE FROM kb_documents WHERE id='doc-a'");
    expect(rows(db, "a")).toEqual([]);
    expect(() => db.exec("INSERT INTO kb_external_publication_documents VALUES('old','tenant-1','b','project-b','doc-b','t',1)")).toThrow(/scope mismatch|FOREIGN KEY/);
  });
});
