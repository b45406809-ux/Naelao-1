// Records real Tavily search responses as replay fixtures (spec D08b.M1.a T1).
// Runs only in a workflow where TAVILY_API_KEY is a repository secret. The key is read
// from the environment, is never written to output, and is not stored in any fixture.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const key = process.env.TAVILY_API_KEY;
if (!key) { console.error("TAVILY_API_KEY is not set"); process.exit(1); }
const outDir = process.argv[2] ?? "tests/fixtures/web-search/tavily";
const queries = [
  { id: "kettle-basic", query: "boiling water kettle safety tips" },
  { id: "rtl-basic", query: "Arabic news websites" },
  { id: "empty-basic", query: "zzqx-nonexistent-term-4417" },
];
await mkdir(outDir, { recursive: true });
for (const q of queries) {
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: key, query: q.query, max_results: 3, search_depth: "basic" }),
  });
  const body = await response.text();
  const fixture = {
    fixture_id: `tavily-${q.id}`,
    provider: "tavily",
    endpoint: "https://api.tavily.com/search",
    request: { query: q.query, max_results: 3, search_depth: "basic" },
    recorded_status: response.status,
    recorded_body: JSON.parse(body.length > 0 && response.ok ? body : "null"),
    recorded_error: response.ok ? undefined : body.slice(0, 300),
    evidence_label: "staging",
  };
  if (body.includes(key)) throw new Error("provider response echoed the key; refusing to write");
  await writeFile(join(outDir, `${fixture.fixture_id}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${fixture.fixture_id} status=${response.status}`);
}
