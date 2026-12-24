// A query against the shared database that names a table no migration creates only fails once deployed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const files = (dir: string, end: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? (["node_modules", "dist", ".wrangler"].includes(entry.name) ? [] : files(join(dir, entry.name), end))
    : entry.name.endsWith(end) && !entry.name.includes(".test.") ? [join(dir, entry.name)] : []);

// Found by this test: the deferred-price-reviews operator route looks a bot up in the shared database, where bots are
// not stored, so it fails when given a project_id. Remove this line with the fix.
const KNOWN = ["workers/agents/src/index.ts: projects"];

describe("shared database queries", () => {
  it("name only tables that a migration creates", () => {
    const created = new Set(files(join(root, "infra/migrations"), ".sql").flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/(?:CREATE (?:VIRTUAL )?(?:TABLE|VIEW)(?: IF NOT EXISTS)?|RENAME TO)\s+["`]?(\w+)/gi)].map((match) => match[1]!.toLowerCase())));
    const unknown = files(join(root, "workers"), ".ts").flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/PLATFORM_DB[!?]*\.prepare\(\s*(["'`])((?:(?!\1)[\s\S])*)\1/g)].flatMap((query) => {
        // Names the query defines for itself (WITH x AS (…)) are not tables.
        const own = new Set([...query[2]!.matchAll(/\b(\w+)(?:\s*\([^)]*\))?\s+AS\s*\(/gi)].map((match) => match[1]!));
        return [...query[2]!.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-z_][a-z0-9_]*)\b(?!\s*\()/g)].map((match) => match[1]!)
          .filter((table) => !created.has(table) && !own.has(table) && !["set", "excluded", "sqlite_master", "json_each"].includes(table))
          .map((table) => `${file.slice(root.length + 1)}: ${table}`);
      }));
    expect([...new Set(unknown)]).toEqual(KNOWN);
  });
});
