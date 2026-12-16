import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// D22.M1.4 / D02.M4.1 (D-045): a shell effect that reads the active Space must go through the
// Space-keyed fetcher (createSpaceFetcher), so a late response from a previous Space is discarded.
// This is a source lint over the shell layout, which owns the manifest, project and sidebar effects.
const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const layout = path.join(root, "apps/shell/src/app/p/[slug]/(shell)/layout.tsx");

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

const SPACE_KEYED_HELPERS = /\b(getShellManifest|listProjects|listThreads|ensureSpaceBot)\(/;

describe("shell layout Space-keyed effects (D22.M1.4 / D02.W6)", () => {
  const source = readFileSync(layout, "utf8");

  it("the layout imports the Space-keyed fetcher", () => {
    expect(source).toMatch(/import \{[^}]*\bcreateSpaceFetcher\b[^}]*\} from "@\/lib\/space-fetch"/);
  });

  it("no effect that reads the active Space calls a Space API helper directly", () => {
    const offenders = effectBodies(source)
      .filter(({ body }) => /\bactiveSpaceId\b/.test(body) && SPACE_KEYED_HELPERS.test(body))
      .map(({ line }) => line);
    expect(offenders).toEqual([]);
  });
});
