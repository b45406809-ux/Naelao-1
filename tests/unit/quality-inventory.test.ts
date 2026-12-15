import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
// @ts-expect-error plain ESM script without type declarations
import { generate } from "../../infra/scripts/quality-inventory.mjs";
// @ts-expect-error plain ESM script without type declarations
import { parseToml } from "../../infra/scripts/quality-inventory/toml.mjs";

const inventoryPath = (name: string) => fileURLToPath(new URL(`../../docs/quality/inventory/${name}`, import.meta.url));

describe("quality inventory generator (NQA03)", () => {
  it("parses the wrangler TOML subset", () => {
    const t = parseToml(`
name = "x" # comment
flags = ["a",
  "b"]
vars = { A = "1", B = "true" }
[triggers]
crons = ["*/5 * * * *"]
[[env.staging.services]]
binding = "S"
service = "svc"
[[env.staging.services]]
binding = "T"
service = "svc2"
[env.staging.vars]
URL = 'https://e.test'
`);
    expect(t.name).toBe("x");
    expect(t.flags).toEqual(["a", "b"]);
    expect(t.vars).toEqual({ A: "1", B: "true" });
    expect(t.triggers.crons).toEqual(["*/5 * * * *"]);
    expect(t.env.staging.services.map((s: { binding: string }) => s.binding)).toEqual(["S", "T"]);
    expect(t.env.staging.vars.URL).toBe("https://e.test");
  });

  it("is deterministic and matches the committed inventory", () => {
    const first = generate();
    const second = generate();
    expect(second).toEqual(first);
    for (const [name, text] of Object.entries(first as Record<string, string>)) {
      expect(readFileSync(inventoryPath(name), "utf8"), `${name} is stale: run node infra/scripts/quality-inventory.mjs`).toBe(text);
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    }
  }, 15_000);

  it("covers every wrangler worker and the core route registrations", () => {
    const files = generate() as Record<string, string>;
    const workers = JSON.parse(files["workers.json"]).workers as Array<{ worker: string }>;
    expect(workers.map((w) => w.worker)).toEqual(expect.arrayContaining(["router", "spaces", "agents", "billing"]));
    const routeInventory = JSON.parse(files["routes.json"]);
    const routes = routeInventory.routes as Array<{ worker: string; method: string; path: string }>;
    expect(Object.keys(routeInventory._meta.counts)).toEqual(workers.map((w) => w.worker));
    expect(routes.some((r) => r.worker === "router" && r.method === "GET" && r.path === "/health")).toBe(true);
    expect(routes.some((r) => r.worker === "eval" && r.method === "POST" && r.path === "/evals")).toBe(true);
    expect(routes.some((r) => r.worker === "auth" && r.method === "POST" && r.path === "/login")).toBe(true);
    expect(routes.some((r) => r.worker === "credentials" && r.method === "POST" && r.path === "/spaces/:spaceId/credentials")).toBe(true);
    expect(routes.some((r) => r.worker === "router" && r.method === "ALL" && r.path === "/v1/webhooks/lemon-squeezy")).toBe(true);
    expect(routes.some((r) => r.worker === "email" && r.method === "POST" && r.path === "/v1/webhooks")).toBe(true);
  });
});
