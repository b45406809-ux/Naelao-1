import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { checkSources, findDynamicFetchCalls, scanRepo } from "../../infra/scripts/check-static-fetch.mjs";

// D14-06: no global fetch( with a non-literal URL outside the allowlisted modules (spec line 5698).
const ALLOW = { entries: [] as Array<{ path: string; reason: string }> };

describe("D14-06 static fetch rule", () => {
  it("flags a bare global fetch whose URL is a variable", () => {
    const source = "export async function load(url: string) { return fetch(url); }";
    expect(findDynamicFetchCalls(source)).toHaveLength(1);
    const result = checkSources([{ path: "workers/example/src/load.ts", source }], ALLOW);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({ path: "workers/example/src/load.ts" });
  });

  it("flags a fetch whose URL is built by concatenation or interpolation", () => {
    expect(findDynamicFetchCalls("fetch('https://x.example/' + id)")).toHaveLength(1);
    expect(findDynamicFetchCalls("fetch(`https://x.example/${id}`)")).toHaveLength(1);
    expect(findDynamicFetchCalls("await fetch(new URL(path, base))")).toHaveLength(1);
  });

  it("allows a literal URL, including one with a scheme separator", () => {
    expect(findDynamicFetchCalls('await fetch("https://api.example.test/v1/status")')).toHaveLength(0);
    expect(findDynamicFetchCalls("await fetch(`https://api.example.test/v1/status`)")).toHaveLength(0);
  });

  it("ignores service-binding and Durable Object stub calls, declarations, and comments", () => {
    const source = [
      "// fetch(url) in a comment is not a call",
      "/* fetch(url) in a block comment */",
      "export class Worker { async fetch(request: Request) { return env.SPACES.fetch(new Request(request.url)); } }",
      "const stub = namespace.get(id); await stub.fetch(request);",
    ].join("\n");
    expect(findDynamicFetchCalls(source)).toHaveLength(0);
  });

  it("does not let a literal URL hide a second dynamic call on the same line", () => {
    const source = 'await fetch("https://ok.example.test/"); await fetch(target);';
    expect(findDynamicFetchCalls(source)).toHaveLength(1);
  });

  it("skips paths on the allowlist and reports allowlisted files as allowed", () => {
    const source = "export const send = (url: string) => fetch(url);";
    const result = checkSources(
      [{ path: "workers/example/src/egress.ts", source }],
      { entries: [{ path: "workers/example/src/egress.ts", reason: "test fixture" }] },
    );
    expect(result.violations).toHaveLength(0);
    expect(result.allowed).toHaveLength(1);
  });

  it("fails a ratchet-baselined file that adds a dynamic call beyond its baseline", () => {
    const source = "export const a = (u: string) => fetch(u);\nexport const b = (v: string) => fetch(v);";
    const allowlist = { entries: [{ path: "workers/example/src/legacy.ts", maxCalls: 1, reason: "baseline" }] };
    const result = checkSources([{ path: "workers/example/src/legacy.ts", source }], allowlist);
    expect(result.violations).toHaveLength(2);
    expect(result.allowed).toHaveLength(0);
  });

  it("passes on the clean tree", () => {
    const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
    const result = scanRepo(repoRoot);
    expect(result.scanned).toBeGreaterThan(100);
    expect(result.violations).toEqual([]);
  });
});
