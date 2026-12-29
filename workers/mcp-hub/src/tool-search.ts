// D11.8.14 progressive disclosure for MCP tools. Above a threshold, the model receives one search tool and
// looks up the catalogue entries it needs, instead of every tool's schema on every turn. Lexical scoring
// (term overlap weighted by IDF over the catalogue) keeps this deterministic, free, and testable without a
// model. A model-based or embedding ranker can replace `searchTools` later without changing callers.

/** Above this many tools the catalogue is disclosed through search. */
export const PROGRESSIVE_DISCLOSURE_THRESHOLD = 30;

const MAX_QUERY_CHARS = 512;
const MAX_QUERY_TERMS = 24;

export interface ToolSummary {
  name: string;
  description: string;
}

export interface ToolIndex {
  tools: ToolSummary[];
  postings: Map<string, number[]>;
  termCounts: Map<string, number>[];
  lengths: number[];
  averageLength: number;
}

export function shouldDiscloseProgressively(toolCount: number): boolean {
  return toolCount > PROGRESSIVE_DISCLOSURE_THRESHOLD;
}

const tokenize = (text: string): string[] =>
  text.toLowerCase().split(/[^a-z0-9]+/).filter(token => token.length > 1);

export function buildToolIndex(tools: readonly ToolSummary[]): ToolIndex {
  const postings = new Map<string, number[]>();
  const termCounts: Map<string, number>[] = [];
  const lengths: number[] = [];
  tools.forEach((tool, docId) => {
    // The name counts twice: it is the identifier the model is most likely to echo back.
    const tokens = [...tokenize(tool.name), ...tokenize(tool.name), ...tokenize(tool.description)];
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    termCounts.push(counts);
    lengths.push(tokens.length);
    for (const term of counts.keys()) {
      const list = postings.get(term) ?? [];
      list.push(docId);
      postings.set(term, list);
    }
  });
  const averageLength = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
  return { tools: [...tools], postings, termCounts, lengths, averageLength };
}

/** BM25-style score over the index. Returns at most `limit` tools with a positive score, best first. */
export function searchTools(index: ToolIndex, query: string, limit: number): ToolSummary[] {
  const terms = [...new Set(tokenize(query.slice(0, MAX_QUERY_CHARS)))].slice(0, MAX_QUERY_TERMS);
  if (terms.length === 0 || limit < 1 || index.tools.length === 0) return [];
  const k1 = 1.2;
  const b = 0.75;
  const total = index.tools.length;
  const scores = new Map<number, number>();
  for (const term of terms) {
    const docs = index.postings.get(term);
    if (!docs) continue;
    const idf = Math.log(1 + (total - docs.length + 0.5) / (docs.length + 0.5));
    for (const docId of docs) {
      const tf = index.termCounts[docId]?.get(term) ?? 0;
      const length = index.lengths[docId] ?? 0;
      const norm = tf * (k1 + 1) / (tf + k1 * (1 - b + b * (index.averageLength ? length / index.averageLength : 1)));
      scores.set(docId, (scores.get(docId) ?? 0) + idf * norm);
    }
  }
  return [...scores.entries()]
    .filter(([, score]) => score > 0)
    .sort((a, b2) => b2[1] - a[1] || index.tools[a[0]]!.name.localeCompare(index.tools[b2[0]]!.name))
    .slice(0, limit)
    .map(([docId]) => index.tools[docId]!);
}

export const PROGRESSIVE_SEARCH_LIMIT = 10;

export interface ToolDisclosure<T extends ToolSummary> {
  /** "full" keeps every tool (at or below the threshold, or no search requested); "search" returns the best matches. */
  disclosure: "full" | "search";
  total: number;
  tools: T[];
  /** With "search": the names of the tools not returned in full, so wording that misses them does not hide them. */
  other_names?: string[];
}

export const PROGRESSIVE_OTHER_NAMES_LIMIT = 1_000;

/**
 * Disclosure for an MCP tool listing. At or below the threshold, or when the caller sends no search query, the
 * full catalogue is returned unchanged so existing callers keep working. Above the threshold a search query
 * returns only the top matches, so the model sees a few schemas instead of every one.
 */
export function disclosureForTools<T extends ToolSummary>(tools: readonly T[], query: string | undefined | null): ToolDisclosure<T> {
  const total = tools.length;
  if (!shouldDiscloseProgressively(total) || !query || query.trim() === "") {
    return { disclosure: "full", total, tools: [...tools] };
  }
  const index = buildToolIndex(tools);
  const matches = searchTools(index, query, PROGRESSIVE_SEARCH_LIMIT);
  const byName = new Map(tools.map(tool => [tool.name, tool] as const));
  const shown = new Set(matches.map(match => match.name));
  const otherNames = tools.map(tool => tool.name).filter(name => !shown.has(name)).slice(0, PROGRESSIVE_OTHER_NAMES_LIMIT);
  return { disclosure: "search", total, tools: matches.map(match => byName.get(match.name)!), other_names: otherNames };
}
