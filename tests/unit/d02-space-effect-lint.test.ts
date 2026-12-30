import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// D22.M1.4 / D02.M4.1 (D-045): a shell effect that reads the active Space must drop a
// late response from a previous Space: its cleanup marks the request stale and the result checks that mark.
// This is a source lint over ShellData, which owns the manifest, bots, sessions and projects effects.
const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const layout = path.join(root, "apps/shell/src/ui/shell/ShellData.tsx");

/** Bodies of every `React.useEffect(` call, found by matching parentheses. */
function effectBodies(source: string): Array<{ line: number; body: string }> {
  const out: Array<{ line: number; body: string }> = [];
  const marker = "React.useEffect(";
  let index = source.indexOf(marker);
  while (index !== -1) {
    let depth = 0;
    let end = index + marker.length - 1;
    for (; end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")") { depth--; if (depth === 0) break; }
    }
    const line = source.slice(0, index).split("\n").length;
    out.push({ line, body: source.slice(index, end + 1) });
    index = source.indexOf(marker, end);
  }
  return out;
}

const SPACE_KEYED_HELPERS = /\b(getShellManifest|getSpacePlan|ensureSpaceBot|listProjects|listThreads|listSharedProjects|listAllApprovals)\(/g;

describe("shell Space-keyed effects (D22.M1.4 / D02.W6)", () => {
  const effects = effectBodies(readFileSync(layout, "utf8")).filter(({ body }) => body.match(SPACE_KEYED_HELPERS));

  it("finds the effects that read the active Space", () => { expect(effects.length).toBeGreaterThanOrEqual(5); });

  it("each one ends its request when the Space changes and checks that before keeping a result", () => {
    const offenders = effects.filter(({ body }) => {
      const cleanup = /return \(\) => \{ (stale = true|request = -1);/.test(body);
      const calls = body.match(SPACE_KEYED_HELPERS)!.length;
      const checks = body.match(/if \((!stale|mine === request)\)/g)?.length ?? 0;
      return !cleanup || checks < calls;
    }).map(({ line }) => line);
    expect(offenders).toEqual([]);
  });

  it("nothing of the last Space stays on screen after switching", () => {
    expect(effects.some(({ body }) => /setManifest\(null\).*setAllBots\(\[\]\).*setThreads\(null\)/.test(body))).toBe(true);
  });
});
