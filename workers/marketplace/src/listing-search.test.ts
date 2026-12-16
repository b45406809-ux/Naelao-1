// D17.8.3 FTS listing search. Runs the generated SQL against the real marketplace_listings migration (0026)
// plus the FTS5 DDL that this module exports for the migration.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LISTING_FTS_DDL, LISTING_FTS_BACKFILL, buildListingSearch } from "./listing-search.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIGRATION = readFileSync(fileURLToPath(new URL("../../../infra/migrations/0026_marketplace.sql", import.meta.url)), "utf8");

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(MIGRATION);
  db.exec(LISTING_FTS_DDL);
  const insert = db.prepare(`INSERT INTO marketplace_listings (id, space_type_id, tenant_id, author_name, name, description, category, status, install_count, published_at)
    VALUES (?, 'st', 't', 'author', ?, ?, ?, ?, ?, ?)`);
  insert.run("l-invoice", "Invoice Chaser", "Follows up unpaid invoices for customers by email", "finance", "published", 50, "2026-12-01");
  insert.run("l-recipes", "Recipe Helper", "Plans weekly meals for customers and shopping lists", "lifestyle", "published", 10, "2026-12-02");
  insert.run("l-draft", "Invoice Draft Tool", "Unpublished invoice helper", "finance", "pending", 99, "2026-12-03");
  insert.run("l-support", "Support Triage", "Sorts customer support tickets by urgency", "support", "published", 30, "2026-12-04");
  db.exec(LISTING_FTS_BACKFILL);
  return db;
}

function run(db: InstanceType<typeof DatabaseSync>, sql: string, values: unknown[]) {
  return db.prepare(sql).all(...(values as never[])) as Array<{ id: string }>;
}

describe("D17.8.3 listing search query", () => {
  it("finds published listings by a word in the name or description, prefix matching included", () => {
    const db = fixture();
    const search = buildListingSearch({ q: "invoic", limit: 20, offset: 0 });
    expect(search).not.toBeNull();
    const ids = run(db, search!.listSql, search!.listValues).map(r => r.id);
    expect(ids).toEqual(["l-invoice"]);
  });

  it("never returns unpublished listings even when they match", () => {
    const db = fixture();
    const search = buildListingSearch({ q: "invoice", limit: 20, offset: 0 })!;
    const ids = run(db, search.listSql, search.listValues).map(r => r.id);
    expect(ids).not.toContain("l-draft");
    const counted = db.prepare(search.countSql).get(...(search.countValues as never[])) as { total: number };
    expect(counted.total).toBe(1);
  });

  it("combines terms with AND and filters by category", () => {
    const db = fixture();
    const both = buildListingSearch({ q: "support tickets", limit: 20, offset: 0 })!;
    expect(run(db, both.listSql, both.listValues).map(r => r.id)).toEqual(["l-support"]);
    const none = buildListingSearch({ q: "support meals", limit: 20, offset: 0 })!;
    expect(run(db, none.listSql, none.listValues)).toEqual([]);
    const byCategory = buildListingSearch({ q: "invoice", category: "lifestyle", limit: 20, offset: 0 })!;
    expect(run(db, byCategory.listSql, byCategory.listValues)).toEqual([]);
  });

  it("ranks by the requested sort and pages with limit and offset", () => {
    const db = fixture();
    const sorted = buildListingSearch({ q: "customer", limit: 2, offset: 0, sort: "installs" })!;
    expect(run(db, sorted.listSql, sorted.listValues).map(r => r.id)).toEqual(["l-invoice", "l-support"]);
    const next = buildListingSearch({ q: "customer", limit: 2, offset: 2, sort: "installs" })!;
    expect(run(db, next.listSql, next.listValues).map(r => r.id)).toEqual(["l-recipes"]);
  });

  it("treats FTS operators and punctuation in user input as plain words", () => {
    const db = fixture();
    const hostile = buildListingSearch({ q: 'invoice" OR tags:* NEAR(', limit: 20, offset: 0 })!;
    expect(hostile.listSql).not.toContain('invoice"');
    expect(() => run(db, hostile.listSql, hostile.listValues)).not.toThrow();
    const wildcard = buildListingSearch({ q: "50%_off", limit: 20, offset: 0 })!;
    expect(run(db, wildcard.listSql, wildcard.listValues)).toEqual([]);
  });

  it("returns null when the query has no searchable words, so the caller answers empty", () => {
    expect(buildListingSearch({ q: "  !!! ", limit: 20, offset: 0 })).toBeNull();
    expect(buildListingSearch({ q: "", limit: 20, offset: 0 })).toBeNull();
  });

  it("keeps the index in step with listing updates and deletes", () => {
    const db = fixture();
    db.prepare("UPDATE marketplace_listings SET description = ? WHERE id = ?").run("Handles refunds", "l-invoice");
    const old = buildListingSearch({ q: "unpaid", limit: 20, offset: 0 })!;
    expect(run(db, old.listSql, old.listValues)).toEqual([]);
    const fresh = buildListingSearch({ q: "refunds", limit: 20, offset: 0 })!;
    expect(run(db, fresh.listSql, fresh.listValues).map(r => r.id)).toEqual(["l-invoice"]);
    db.prepare("DELETE FROM marketplace_listings WHERE id = ?").run("l-invoice");
    expect(run(db, fresh.listSql, fresh.listValues)).toEqual([]);
  });

  it("caps the number of query terms", () => {
    const many = Array.from({ length: 40 }, (_, i) => `term${i}`).join(" ");
    const search = buildListingSearch({ q: many, limit: 20, offset: 0 })!;
    const match = String(search.listValues[0]);
    expect(match.split(" ")).toHaveLength(8);
    expect(match).not.toContain("term8");
  });
});
