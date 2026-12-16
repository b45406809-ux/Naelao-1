import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Spec D05.8.18: the AutoRAG search branch in the knowledge worker is dead (useAutoRag was a
// constant false). Accept: a source grep shows no AutoRAG search call or retrieval mode left.
const source = readFileSync(new URL("../../workers/knowledge/src/index.ts", import.meta.url), "utf8");

describe("knowledge search has no dead AutoRAG branch (D05.8.18)", () => {
  it("does not call the AutoRAG search API or name an autorag retrieval mode", () => {
    expect(source).not.toMatch(/\.autorag\(/);
    expect(source).not.toMatch(/useAutoRag/);
    expect(source).not.toMatch(/retrieval_mode:\s*"autorag"/);
    expect(source).not.toMatch(/mode:\s*"autorag"\s*\|/);
  });
});
