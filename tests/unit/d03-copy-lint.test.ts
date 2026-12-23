import { describe, it, expect } from "vitest";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, statSync } from "node:fs";

// D03.W7 / D03.M4.1 copy lint: no user-visible "project" copy in the shell. The bot page must say "bot" with no
// exceptions. The baseline is zero: no shell file may carry user-visible "project" copy, developer-mode copy included.
//
// Scan rules: JSX text nodes, and quoted or template string literals that contain a space and the word
// "project" (after removing ${...} interpolations, so identifiers like project.name do not count). Import and
// comment lines are skipped.

const SHELL_SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps/shell/src");
const BOT_PAGE = "app/p/[slug]/(shell)/bots/page.tsx";

// Empty: D03.W7 removed the recorded debt. Any user-visible "project" copy now fails the regression test.
const BASELINE: Record<string, number> = {};

// Part 24 (P24.13): shared Projects are a different thing from bots and are called Projects on their own page.
const SHARED_PROJECT_SURFACE = "app/p/[slug]/(shell)/shared-projects/";

const WORD = /\bprojects?\b/i;
const JSX_TEXT = />([^<>{}]*)</g;
const STRING_LITERAL = /"[^"\n]*"|'[^'\n]*'|`[^`\n]*`/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".tsx") && !name.includes(".test.")) out.push(path);
  }
  return out;
}

function countUserVisibleProjectCopy(source: string): number {
  let count = 0;
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("import ") || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    for (const match of line.matchAll(JSX_TEXT)) if (WORD.test(match[1])) count += 1;
    for (const match of line.matchAll(STRING_LITERAL)) {
      const text = match[0].slice(1, -1).replace(/\$\{[^}]*\}/g, "");
      if (WORD.test(text) && text.trim().includes(" ")) count += 1;
    }
  }
  return count;
}

const counts = new Map<string, number>();
for (const file of walk(SHELL_SRC)) {
  const n = countUserVisibleProjectCopy(readFileSync(file, "utf8"));
  if (n > 0) counts.set(relative(SHELL_SRC, file).split("\\").join("/"), n);
}

describe("D03.W7 copy lint: 'project' is not user-visible copy", () => {
  it("the bot page has no user-visible 'project' copy", () => {
    expect(counts.get(BOT_PAGE) ?? 0).toBe(0);
  });

  it("no shell file gains user-visible 'project' copy beyond its recorded baseline", () => {
    const regressions: string[] = [];
    for (const [file, n] of counts) {
      if (file.startsWith(SHARED_PROJECT_SURFACE)) continue;
      const allowed = BASELINE[file] ?? 0;
      if (n > allowed) regressions.push(`${file}: ${n} > baseline ${allowed}`);
    }
    expect(regressions).toEqual([]);
  });

  it("the baseline has no stale entries", () => {
    const stale = Object.keys(BASELINE).filter((file) => (counts.get(file) ?? 0) < BASELINE[file]);
    expect(stale).toEqual([]);
  });
});
