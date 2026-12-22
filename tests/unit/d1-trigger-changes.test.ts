import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// D1 includes rows written by triggers in meta.changes. On a table with such a trigger,
// "changes === 1" reads a successful write as a failure (D-088). Use ">= 1" or "< 1".
const migrations = "infra/migrations";
const triggered = new Map<string, Set<string>>();
for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql"))) {
  const sql = readFileSync(join(migrations, file), "utf8");
  for (const m of sql.matchAll(/CREATE TRIGGER(?: IF NOT EXISTS)?\s+\w+\s+(?:AFTER|BEFORE)\s+(INSERT|UPDATE|DELETE)(?:\s+OF\s+[\w,\s]+?)?\s+ON\s+(\w+)([\s\S]*?)\bEND\s*;/gi)) {
    const body = m[3]!.split(/\bBEGIN\b/i).slice(1).join(" ");
    if (!/\b(INSERT|UPDATE|DELETE)\b/i.test(body)) continue;
    const verbs = triggered.get(m[2]!) ?? new Set<string>();
    triggered.set(m[2]!, verbs.add(m[1]!.toUpperCase()));
  }
}

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist"].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, found);
    else if (entry.name.endsWith(".ts") && !entry.name.includes(".test.")) found.push(path);
  }
  return found;
}

describe("exact changed-row checks on tables with writing triggers", () => {
  it("finds none", () => {
    const hits: string[] = [];
    for (const file of [...sources("workers"), ...sources("packages")]) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!/changes[^\n;]{0,20}?(!==|===)\s*1\b/.test(line)) return;
        const near = lines.slice(Math.max(0, i - 25), i + 1).join("\n");
        for (const m of near.matchAll(/\b(INSERT|UPDATE|DELETE)(?: OR \w+)?(?: INTO| FROM)?\s+(\w+)/g)) {
          if (triggered.get(m[2]!)?.has(m[1]!)) { hits.push(`${file}:${i + 1} (${m[2]})`); break; }
        }
      });
    }
    expect(triggered.has("space_members")).toBe(true);
    expect(hits).toEqual([]);
  });
});
