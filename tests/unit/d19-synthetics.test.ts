// D19.8.6 / T0-14: synthetic probe URLs come from the environment; staging runs every 5 minutes against
// the real staging hosts, reaching the router over a service binding (same-account workers.dev fetch can
// fail with Cloudflare error 1042).
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSyntheticChecks, runSyntheticCycle } from "../../workers/synthetics/src/index.js";

const ROOT = new URL("../../workers/synthetics/", import.meta.url);
const toml = readFileSync(new URL("wrangler.toml", ROOT), "utf8");

/** Text of one TOML table, from its header line up to the next header. */
function table(header: string): string {
  const lines = toml.split("\n");
  const start = lines.indexOf(header);
  if (start < 0) return "";
  const end = lines.findIndex((line, i) => i > start && line.startsWith("["));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

const db = {
  prepare: () => ({ run: async () => {}, bind: () => ({ run: async () => {}, first: async () => null }) }),
} as never;

describe("synthetic probe targets (T0-14)", () => {
  it("builds every URL from the values it is given", () => {
    expect(buildSyntheticChecks("https://api.example.test/", "https://shell.example.test/")).toEqual([
      { name: "router_health", url: "https://api.example.test/health" },
      { name: "platform_dependencies", url: "https://api.example.test/health/dependencies" },
      { name: "shell_page", url: "https://shell.example.test/login" },
    ]);
  });

  it("hardcodes no host in worker code", () => {
    const src = new URL("src/", ROOT);
    for (const file of readdirSync(src).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
      expect(readFileSync(new URL(file, src), "utf8"), file).not.toMatch(/https?:\/\/|workers\.dev|pages\.dev|naelao\.com/);
    }
  });

  it("probes the router through the ROUTER binding and the shell over the public network", async () => {
    const viaBinding: string[] = [];
    const viaPublic: string[] = [];
    const results = await runSyntheticCycle(
      {
        PLATFORM_DB: db,
        PLATFORM_API_URL: "https://api.example.test",
        SHELL_URL: "https://shell.example.test",
        ROUTER: { fetch: async (input: RequestInfo | URL) => { viaBinding.push(String(input)); return new Response("ok"); } } as never,
      },
      async (input) => { viaPublic.push(String(input)); return new Response("ok"); },
    );
    expect(viaBinding).toEqual(["https://api.example.test/health", "https://api.example.test/health/dependencies"]);
    expect(viaPublic).toEqual(["https://shell.example.test/login"]);
    expect(results.every((r) => r.success)).toBe(true);
  });
});

describe("synthetics wrangler config", () => {
  it("runs staging every 5 minutes against the staging hosts from vars", () => {
    expect(table("[env.staging.triggers]")).toContain('crons = ["*/5 * * * *"]');
    const vars = table("[env.staging]");
    expect(vars).toContain('PLATFORM_API_URL = "https://naelao-router-staging.crzzphillip.workers.dev"');
    expect(vars).toContain('SHELL_URL = "https://naelao-shell-staging.pages.dev"');
  });

  it("binds ROUTER to the staging router", () => {
    const services = table("[[env.staging.services]]");
    expect(services).toContain('binding = "ROUTER"');
    expect(services).toContain('service = "naelao-router-staging"');
  });

  it("leaves production as it was", () => {
    expect(table("[env.production.triggers]")).toContain('crons = ["* * * * *"]');
    expect(table("[env.production]")).toContain('PLATFORM_API_URL = "https://api.naelao.com"');
    expect(toml).not.toContain("env.production.services");
  });

  it("has a current compatibility date", () => {
    const date = /^compatibility_date = "(\d{4}-\d{2}-\d{2})"/m.exec(toml)?.[1] ?? "";
    expect(date >= "2026-09-29").toBe(true);
  });
});
