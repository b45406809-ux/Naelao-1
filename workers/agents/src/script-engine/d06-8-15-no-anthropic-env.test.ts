import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { app } from "../index.js";
import { webSearch } from "./prebuilt/web-search.js";

// D06.8.15 T0: after the vendor cutover the agents worker must start and run a web-grounded call
// with no ANTHROPIC_* binding at all. The platform's Anthropic key is vestigial: no declaration,
// no read and no body threading may remain in index.ts.

const indexSource = readFileSync(new URL("../index.ts", import.meta.url), "utf8");

// Env with the platform secret and no ANTHROPIC_* binding. Other bindings are absent on purpose:
// the worker must start from validateEnv alone.
const envWithoutAnthropic = { ENVIRONMENT: "test", PLATFORM_SECRET: "test-platform-secret" } as never;

describe("D06.8.15 agents worker runs with no ANTHROPIC_* env", () => {
  it("index.ts declares and reads no ANTHROPIC_* binding in code (comments excluded)", () => {
    const codeLines = indexSource.split("\n").filter(line => !/^\s*(\/\/|\*|\/\*\*)/.test(line));
    const offenders = codeLines.filter(line => /ANTHROPIC_[A-Z_]+/.test(line));
    expect(offenders).toEqual([]);
  });

  it("starts: /health answers ok without any ANTHROPIC_* env", async () => {
    const res = await app.request("/health", {}, envWithoutAnthropic);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", service: "agents" });
  });

  it("runs a mocked web-grounded search with no ANTHROPIC_* env", async () => {
    const payload = { results: [{ title: "Example", url: "https://example.invalid/page" }] };
    const knowledgeWorker = {
      fetch: vi.fn(async (_req: Request) => new Response(JSON.stringify(payload), {
        status: 200, headers: { "content-type": "application/json" },
      })),
    };
    const ctx = {
      env: { tenantId: "tenant-qa", spaceId: "space-qa", platformSecret: "test-platform-secret", knowledgeWorker },
      run: vi.fn(),
    } as never;
    const result = await webSearch.operations["search"]!({ query: "naelao" }, ctx);
    expect(result).toEqual(payload);
    expect(knowledgeWorker.fetch).toHaveBeenCalledTimes(1);
    const sent = knowledgeWorker.fetch.mock.calls[0]![0] as Request;
    expect(new URL(sent.url).pathname).toBe("/internal/web-search/search");
    expect(sent.headers.get("x-naelao-tenant-id")).toBe("tenant-qa");
  });
});
