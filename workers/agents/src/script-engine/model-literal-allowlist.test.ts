import { access, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const workersRoot = new URL("../../../../workers/", import.meta.url);
const allowlistUrl = new URL("../../../model-literal-allowlist.json", import.meta.url);
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".jsx"]);
const forbiddenModelLiteral = new RegExp([
  "claude", String.fromCharCode(45), "|gpt", String.fromCharCode(45), "|@cf", String.fromCharCode(47),
].join(""));

async function filesUnder(directory: URL): Promise<URL[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const children = await Promise.all(entries.map(async (entry) => {
    const child = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    if (entry.isDirectory()) return filesUnder(child);
    return sourceExtensions.has(entry.name.slice(entry.name.lastIndexOf("."))) ? [child] : [];
  }));
  return children.flat();
}

async function findViolations(): Promise<string[]> {
  const allowlist = JSON.parse(await readFile(allowlistUrl, "utf8")) as Record<string, string>;
  const workers = await readdir(workersRoot, { withFileTypes: true });
  const roots = await Promise.all(workers.filter((entry) => entry.isDirectory()).map(async (entry) => {
    const sourceRoot = new URL(`${entry.name}/src/`, workersRoot);
    try { await access(sourceRoot); return sourceRoot; } catch { return undefined; }
  }));
  const files = (await Promise.all(roots.filter((root): root is URL => root !== undefined).map(filesUnder))).flat();
  const violations: string[] = [];
  for (const file of files) {
    const relative = decodeURIComponent(file.pathname.slice(new URL("../../../../", import.meta.url).pathname.length));
    if (allowlist[relative]) continue;
    if (forbiddenModelLiteral.test(await readFile(file, "utf8"))) violations.push(relative);
  }
  return violations;
}

describe("D06.M1.1.a source model literal guard", () => {
  it("rejects model literals in newly added worker source files", async () => {
    expect(await findViolations()).toEqual([]);
  });

  it("catches an adversarial provider literal in a newly added source file", async () => {
    const probe = new URL("../__model_literal_guard_probe__.ts", import.meta.url);
    await writeFile(probe, `const unsupported = "${"@cf"}/${"meta/llama"}";`);
    try {
      expect(await findViolations()).toContain("workers/agents/src/__model_literal_guard_probe__.ts");
    } finally {
      await unlink(probe);
    }
  });
});
