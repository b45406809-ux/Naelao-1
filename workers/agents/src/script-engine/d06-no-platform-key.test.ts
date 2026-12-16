import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// D06.8.15: the platform Anthropic key is vestigial after the vendor cutover. No wake, dispatch or heartbeat
// body may carry it, and the reasoner takes no api key of its own (model access is gateway-only).
const indexSource = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
const reasonerSource = readFileSync(new URL("./reasoner.ts", import.meta.url), "utf8");

describe("D06.8.15 platform key is not threaded through agent request bodies", () => {
  it("index.ts never sends ANTHROPIC_API_KEY as a body apiKey", () => {
    const sites = indexSource.split("\n").filter(line => /apiKey:\s*(c\.env|env)\.ANTHROPIC_API_KEY/.test(line));
    expect(sites).toEqual([]);
  });

  it("the reasoner declares no required apiKey dependency", () => {
    expect(reasonerSource).not.toMatch(/^\s*apiKey: string;/m);
  });
});
