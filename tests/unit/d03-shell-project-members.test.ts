import { describe, it, expect } from "vitest";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync, statSync } from "node:fs";

// D03.W3 / A-D03-M1.2: project_members writes are retired (410) on the Spaces worker, and the
// Shell must not call the retired POST/DELETE /projects/:pid/members routes.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHELL_SRC = join(ROOT, "apps/shell/src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe("D03.W3 project membership writes are retired", () => {
  it("the Shell source never calls POST or DELETE on /projects/:pid/members", () => {
    const offenders: string[] = [];
    // A call site builds a path containing `/projects/` and `/members`, then names a write method
    // within a short window of the same call expression.
    const pattern = /\/projects\/[^`"'\n]*\/members[^`"'\n]*[`"'][\s\S]{0,200}?method:\s*["'`](POST|DELETE)["'`]/;
    for (const file of sourceFiles(SHELL_SRC)) {
      const text = readFileSync(file, "utf8");
      if (pattern.test(text)) offenders.push(relative(ROOT, file).split(sep).join("/"));
    }
    expect(offenders).toEqual([]);
  });

  it("the Spaces worker answers project member writes with 410 project_membership_retired", () => {
    const spaces = readFileSync(join(ROOT, "workers/spaces/src/index.ts"), "utf8");
    expect(spaces).toMatch(/app\.post\("\/spaces\/:spaceId\/projects\/:projectId\/members", \(c\) => projectMemberWriteRetired\(c\)\);/);
    expect(spaces).toMatch(/app\.delete\("\/spaces\/:spaceId\/projects\/:projectId\/members\/:userId", \(c\) => projectMemberWriteRetired\(c\)\);/);
    expect(spaces).toMatch(/project_membership_retired[\s\S]{0,80}\}, 410\)/);
  });
});
