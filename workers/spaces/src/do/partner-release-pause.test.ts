import { describe, expect, it } from "vitest";
import { signHmac } from "@naelao/crypto";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { MicroAppDO } from "./MicroAppDO.js";

const secret = "pause-test-secret";
const html = "<main>Partner books screen</main>";
const artifactSha256 = "a".repeat(64);

async function sha256(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function harness(options: { database?: "broken"; enabled?: string } = {}) {
  const storage = createDOStorage();
  const sql = { get databaseSize() { return storage.sql.databaseSize; }, exec<T = unknown>(query: string, ...args: unknown[]) {
    const result = storage.sql.exec<T>(query, ...args);
    return { ...result, [Symbol.iterator]: () => result.toArray()[Symbol.iterator]() };
  } };
  const paused = new Set<string>();
  const PLATFORM_DB = { prepare: () => ({ bind: (id: string) => ({ first: async () => {
    if (options.database === "broken") throw new Error("d1_unavailable");
    return paused.has(id) ? { paused: 1 } : null;
  } }) }) };
  const app = new MicroAppDO({ storage: { ...storage, sql, deleteAlarm: async () => undefined, setAlarm: async () => undefined } } as never,
    { PLATFORM_SECRET: secret, PLATFORM_DB, PARTNER_RELEASES_ENABLED: options.enabled ?? "true" } as never);
  const manifestJson = JSON.stringify({ id: "ext_books", bundle: { id: "ext_books", version: "1.0.0", primitives: [{ kind: "canvas", component: "./books.html" }] } });
  const hostSignature = await signHmac(JSON.stringify(["ext_books", "1.0.0", manifestJson, artifactSha256]), secret);
  const canvasSha256 = await sha256(html);
  const releaseProof = { extensionId: "ext_books", version: "1.0.0", manifestJson, artifactSha256, hostSignature, canvasPath: "./books.html",
    canvasSha256, bindingSignature: await signHmac(JSON.stringify(["ext_books", "1.0.0", manifestJson, artifactSha256, hostSignature, "./books.html", canvasSha256]), secret) };
  const call = (method: string, path: string, body?: unknown) => app.fetch(new Request(`http://micro-app${path}`, { method,
    headers: { "x-naelao-role": "owner", "x-naelao-user-id": "owner", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const install = () => call("POST", "/initialize", { appId: "books", scope: "SPACE_SHARED", gadgetTier: 3,
    defaultSchemaSql: "CREATE TABLE records(id TEXT PRIMARY KEY);", html, releaseProof });
  const mcp = async (method: string, params?: unknown) => (await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method, params }));
  const add = (id: string) => mcp("tools/call", { name: "app_books_insert", arguments: { table: "records", record: { id } } });
  return { call, install, mcp, add, pause: () => paused.add("ext_books"), resume: () => paused.clear() };
}

describe("a paused partner add-on", () => {
  it("shows a notice, takes no writes, keeps the records readable and comes back", async () => {
    const t = await harness();
    expect((await t.install()).status).toBe(201);
    expect((await t.add("one")).status).toBe(200);
    t.pause();
    const screen = await (await t.call("GET", "/app")).text();
    expect(screen).toContain("Naelao paused this add-on");
    expect(screen).not.toContain("Partner books screen");
    expect((await t.add("two")).status).toBe(423);
    expect((await t.call("POST", "/api/data", { table: "records", record: { id: "two" } })).status).toBe(423);
    expect((await t.call("DELETE", "/api/data?table=records&id=one")).status).toBe(423);
    const tools = await (await t.mcp("tools/list")).json() as { result: { tools: Array<{ name: string }> } };
    expect(tools.result.tools.map(tool => tool.name)).toEqual(["app_books_list", "app_books_get"]);
    const rows = await (await t.mcp("tools/call", { name: "app_books_list", arguments: { table: "records" } })).text();
    expect(rows).toContain("one");
    expect(rows).not.toContain("two");
    t.resume();
    expect(await (await t.call("GET", "/app")).text()).toContain("Partner books screen");
    expect((await t.add("two")).status).toBe(200);
  });

  it("cannot be installed while paused", async () => {
    const t = await harness();
    t.pause();
    expect((await t.install()).status).toBe(423);
  });

  it("does not run when the answer is unknown and partner releases are on, and runs when they are off", async () => {
    const on = await harness({ database: "broken" });
    expect((await on.install()).status).not.toBe(201);
    const off = await harness({ database: "broken", enabled: "false" });
    expect((await off.install()).status).toBe(201);
    expect(await (await off.call("GET", "/app")).text()).toContain("Partner books screen");
  });
});
