// D17.8.3 FTS5 listing search. The marketplace search box uses this module instead of LIKE scans.
// The FTS table is standalone (keyed by listing id, not rowid), so a VACUUM that renumbers rowids cannot
// break the link. Published status and category are checked against marketplace_listings at query time.

/** Migration DDL: FTS5 index plus triggers that keep it in step with marketplace_listings. */
export const LISTING_FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS marketplace_listings_fts USING fts5(
  id UNINDEXED, name, description, category, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS marketplace_listings_fts_ai AFTER INSERT ON marketplace_listings BEGIN
  INSERT INTO marketplace_listings_fts(id, name, description, category) VALUES (new.id, new.name, new.description, new.category);
END;
CREATE TRIGGER IF NOT EXISTS marketplace_listings_fts_ad AFTER DELETE ON marketplace_listings BEGIN
  DELETE FROM marketplace_listings_fts WHERE id = old.id;
END;
CREATE TRIGGER IF NOT EXISTS marketplace_listings_fts_au AFTER UPDATE OF name, description, category ON marketplace_listings BEGIN
  DELETE FROM marketplace_listings_fts WHERE id = old.id;
  INSERT INTO marketplace_listings_fts(id, name, description, category) VALUES (new.id, new.name, new.description, new.category);
END;`;

/** Full rebuild of the index from the listings table. Safe to run more than once. */
export const LISTING_FTS_BACKFILL = `
DELETE FROM marketplace_listings_fts;
INSERT INTO marketplace_listings_fts(id, name, description, category)
  SELECT id, name, description, category FROM marketplace_listings;`;

const MAX_TERMS = 8;
const MAX_QUERY_CHARS = 256;

const SORTS: Record<string, string> = {
  installs: "l.install_count DESC",
  rating: "l.avg_rating DESC",
  newest: "l.published_at DESC",
};

export interface ListingSearchInput {
  q: string;
  category?: string;
  sort?: string;
  limit: number;
  offset: number;
}

export interface ListingSearch {
  listSql: string;
  listValues: unknown[];
  countSql: string;
  countValues: unknown[];
}

/**
 * Turns free text into an FTS5 expression. Every word becomes a quoted prefix term, so operators, quotes,
 * colons and wildcards in user input are inert. Terms are ANDed. Returns null when no word remains.
 */
export function ftsMatchExpression(q: string): string | null {
  const words = q.slice(0, MAX_QUERY_CHARS).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return null;
  return words.slice(0, MAX_TERMS).map(word => `"${word}"*`).join(" ");
}

/** Builds the list and count statements for a search, or null when the query has no searchable words. */
export function buildListingSearch(input: ListingSearchInput): ListingSearch | null {
  const match = ftsMatchExpression(input.q);
  if (!match) return null;
  const clauses = ["marketplace_listings_fts MATCH ?", "l.status = 'published'"];
  const filterValues: unknown[] = [match];
  if (input.category) {
    clauses.push("l.category = ?");
    filterValues.push(input.category);
  }
  const where = clauses.join(" AND ");
  const from = "FROM marketplace_listings_fts JOIN marketplace_listings AS l ON l.id = marketplace_listings_fts.id";
  const order = SORTS[input.sort ?? "installs"] ?? SORTS.installs;
  return {
    listSql: `SELECT l.* ${from} WHERE ${where} ORDER BY ${order}, l.id LIMIT ? OFFSET ?`,
    listValues: [...filterValues, input.limit, input.offset],
    countSql: `SELECT COUNT(*) AS total ${from} WHERE ${where}`,
    countValues: filterValues,
  };
}
