import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { provisionSpace, type Env } from "../../workers/provisioner/src/index.js";
import { retryCleanupOutbox } from "../../workers/provisioner/src/cleanup-outbox.js";
import spacesWorker from "../../workers/spaces/src/index.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "../../workers/spaces/src/do/SpaceDO.js";
import { SpaceTypeRegistryDO } from "../../workers/spaces/src/do/SpaceTypeRegistryDO.js";
import { WORKSPACE_MANIFEST } from "../../workers/spaces/src/workspace-manifest.js";
import { createDOStorage, type DOStorage } from "./helpers/sqlite-do-shim.js";
import { createFakeD1, type FakeD1 } from "../stubs/d1-sqlite.js";

// D21-06 (spec D21.M2.1): a failure at any provisioning step leaves no row behind, and success emits a receipt.
// The provisioner runs against the real Spaces worker, SpaceDO and SpaceType registry on real SQLite.

const directory = join(__dirname, "../../infra/migrations");
const migrations = readdirSync(directory).filter((name) => /^\d+.*\.sql$/.test(name)).sort()
  .map((name) => readFileSync(join(directory, name), "utf8"));

/** Replaying 370+ migrations takes over a second, so they run once and every harness replays the result. */
const template = (() => {
  const { db } = createFakeD1(migrations);
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ type: string; name: string; sql: string }>;
  const virtual = objects.filter((o) => o.sql.startsWith("CREATE VIRTUAL")).map((o) => o.name);
  // Virtual tables create their own shadow tables.
  const tables = objects.filter((o) => o.type === "table" && !virtual.some((name) => o.name.startsWith(`${name}_`)));
  const data = tables.filter((o) => !virtual.includes(o.name)).map((o) => ({
    name: o.name, rows: db.prepare(`SELECT * FROM "${o.name}"`).all() as Array<Record<string, unknown>>,
  }));
  return { tables, data, rest: objects.filter((o) => o.type !== "table") };
})();

function migratedD1(): FakeD1 {
  const d1 = createFakeD1([]);
  d1.db.exec("PRAGMA foreign_keys = OFF");
  for (const table of template.tables) d1.db.exec(table.sql);
  for (const { name, rows } of template.data) {
    for (const row of rows) {
      const columns = Object.keys(row);
      d1.db.prepare(`INSERT INTO "${name}" (${columns.map((c) => `"${c}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
        .run(...(Object.values(row) as never[]));
    }
  }
  for (const object of template.rest) d1.db.exec(object.sql);
  return d1;
}

const SPACE = "space-abcdef12";
const TENANT = "tenant-a";
const USER = "user-1";
const HOOK = "https://93.184.216.34/provision";
const SECRET = "provisioner-allornothing-secret";

/** Rows that stay after a rollback on purpose: the failed Space itself, and the search-cache generation its
 *  status changes bump. */
const KEPT_D1 = new Set(["spaces", "kb_search_cache_freshness"]);
// The root-space registry row and its assistant; monotonic authority revisions fence old grants.
const KEPT_DO = new Set(["spaces", "space_assistants", "membership_authority_revisions"]);

interface Fault { at: number; mode: "before" | "after" }

type Rows = Record<string, string[]>;

function dump(names: string[], query: (sql: string) => unknown[]): Rows {
  const rows: Rows = {};
  for (const name of names) rows[name] = query(`SELECT * FROM "${name}"`).map((row) => JSON.stringify(row)).sort();
  return rows;
}

const TABLES = "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%'";

function d1Rows(db: FakeD1): Rows {
  const names = (db.db.prepare(TABLES).all() as Array<{ name: string }>).map((r) => r.name);
  return dump(names, (sql) => db.db.prepare(sql).all());
}

function doRows(storage: DOStorage): Rows {
  const names = storage.sql.exec<{ name: string }>(TABLES).toArray().map((r) => r.name);
  return dump(names, (sql) => storage.sql.exec(sql).toArray());
}

/** Table names whose rows differ from the baseline. */
function changed(before: Rows, after: Rows, kept: Set<string>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, rows] of Object.entries(after)) {
    if (kept.has(name)) continue;
    const added = rows.filter((row) => !(before[name] ?? []).includes(row));
    const removed = (before[name] ?? []).filter((row) => !rows.includes(row));
    if (added.length + removed.length > 0) out[name] = [...added, ...removed];
  }
  return out;
}

async function harness() {
  const db = migratedD1();
  db.db.prepare("INSERT INTO orgs (id, name, status, owner_id) VALUES (?, 'Org', 'active', 'owner-1')").run(TENANT);
  db.db.prepare("INSERT INTO spaces (id, tenant_id, spacetype_id, name, status) VALUES (?, ?, 'workspace', 'Acme', 'provisioning')").run(SPACE, TENANT);

  const spaceStorage = createDOStorage();
  applyMigrations(spaceStorage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const spaceDo = new SpaceDO({ storage: spaceStorage } as never, { PLATFORM_SECRET: SECRET, PLATFORM_DB: db } as never);

  const registryStorage = createDOStorage();
  const registry = new SpaceTypeRegistryDO({ storage: registryStorage } as never, {} as never);
  const manifest = {
    ...WORKSPACE_MANIFEST,
    backend: { ...WORKSPACE_MANIFEST.backend, r2Prefixes: ["kb", "files"], scriptAgentsEnabled: true, spaceDoInitHook: "init" },
    ui: {
      ...WORKSPACE_MANIFEST.ui,
      externalPortal: { enabled: true, templateId: "t", defaultSlug: "acme", deploymentType: "cf-pages", customDomain: false, authModel: "public" },
    },
    lifecycle: { ...WORKSPACE_MANIFEST.lifecycle, provisionerWorker: HOOK },
  };
  const registered = await registry.fetch(new Request("https://registry/register", {
    method: "POST", body: JSON.stringify({ manifest, authorId: "naelao" }),
  }));
  expect(await registered.json()).toMatchObject({ accepted: true });

  const spacesEnv = {
    PLATFORM_DB: db, PLATFORM_SECRET: SECRET,
    NAELAO_CONFIG_KV: { get: async () => null, put: async () => {} },
    SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: (r: Request) => spaceDo.fetch(r) }) },
    SPACE_TYPE_REGISTRY_DO: { idFromName: (name: string) => name, get: () => ({ fetch: (r: Request) => registry.fetch(r) }) },
  } as never;

  const operations: string[] = [];
  const state: { fault: Fault | null; armed: boolean; down: Set<string> } = { fault: null, armed: false, down: new Set() };
  /** Every call that leaves the provisioner goes through here. */
  const op = async <T>(label: string, run: () => Promise<T> | T): Promise<T> => {
    if ([...state.down].some((part) => label.includes(part))) throw new Error(`down ${label}`);
    if (!state.armed) return run();
    const index = operations.push(label) - 1;
    if (state.fault?.at !== index) return run();
    if (state.fault.mode === "after") await run();
    throw new Error(`injected ${label}`);
  };

  const wrap = (statement: ReturnType<FakeD1["prepare"]>, sql: string): any => {
    const label = `d1 ${sql.replace(/\s+/g, " ").slice(0, 60)}`;
    return {
      raw: statement,
      bind: (...args: unknown[]) => wrap(statement.bind(...args), sql),
      first: () => op(label, () => statement.first()),
      all: () => op(label, () => statement.all()),
      run: () => op(label, () => statement.run()),
    };
  };
  const platformDb = {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    batch: (statements: Array<{ raw: ReturnType<FakeD1["prepare"]> }>) => op("d1 batch", () => db.batch(statements.map((s) => s.raw))),
  };

  const spacesKv = new Map<string, string>();
  const portalKv = new Map<string, string>();
  const kvNamespace = (name: string, map: Map<string, string>) => ({
    put: (key: string, value: string) => op(`${name} put ${key}`, () => { map.set(key, value); }),
    get: (key: string, type?: string) => op(`${name} get ${key}`, () => {
      const value = map.get(key);
      return value === undefined ? null : type === "json" ? JSON.parse(value) : value;
    }),
    delete: (key: string) => op(`${name} delete ${key}`, () => { map.delete(key); }),
  });

  const r2 = new Map<string, { bytes: Uint8Array; etag: string; customMetadata: Record<string, string> }>();
  let etag = 0;
  const scriptsR2 = {
    head: (key: string) => op(`r2 head ${key}`, () => {
      const o = r2.get(key);
      return o ? { etag: o.etag, size: o.bytes.length, customMetadata: o.customMetadata } : null;
    }),
    get: (key: string) => op(`r2 get ${key}`, () => {
      const o = r2.get(key);
      return o ? { etag: o.etag, size: o.bytes.length, customMetadata: o.customMetadata, arrayBuffer: async () => o.bytes.slice().buffer } : null;
    }),
    put: (key: string, value: string | Uint8Array, options?: { customMetadata?: Record<string, string> }) => op(`r2 put ${key}`, () => {
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
      const object = { bytes, etag: `e${++etag}`, customMetadata: options?.customMetadata ?? {} };
      r2.set(key, object);
      return { etag: object.etag };
    }),
    list: (options: { prefix: string }) => op("r2 list", () => ({
      objects: [...r2.keys()].filter((key) => key.startsWith(options.prefix)).map((key) => ({ key })), truncated: false,
    })),
    delete: (keys: string[]) => op("r2 delete", () => { keys.forEach((key) => r2.delete(key)); }),
  };

  const external = new Set<string>();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe(HOOK);
    const body = JSON.parse(String(init.body)) as { action: string; spaceId: string };
    return op(`hook ${body.action}`, () => {
      if (body.action === "provision") external.add(body.spaceId); else external.delete(body.spaceId);
      return new Response(null, { status: 200 });
    });
  });

  const env = {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: SECRET,
    PLATFORM_DB: platformDb,
    SPACES_KV: kvNamespace("spaces-kv", spacesKv),
    PORTAL_KV: kvNamespace("portal-kv", portalKv),
    SCRIPTS_R2: scriptsR2,
    SPACES_WORKER: {
      fetch: (request: Request) => op(`spaces ${request.method} ${new URL(request.url).pathname}`,
        async () => spacesWorker.fetch(request, spacesEnv)),
    },
    AGENTS_WORKER: {
      fetch: (request: Request) => op(`agents ${request.method} ${new URL(request.url).pathname}`,
        () => Response.json({ granted: true, fencingToken: 1 })),
    },
  } as unknown as Env;

  const baseline = { d1: d1Rows(db), space: doRows(spaceStorage), registry: doRows(registryStorage) };
  const provision = () => provisionSpace({
    type: "space_provision", spaceId: SPACE, tenantId: TENANT, userId: USER, spaceTypeId: "workspace",
    spaceName: "Acme", requestedAt: "2026-10-21T00:00:00.000Z",
  }, env);
  const status = () => (db.db.prepare("SELECT status FROM spaces WHERE id = ?").get(SPACE) as { status: string }).status;
  const residue = () => ({
    d1: changed(baseline.d1, d1Rows(db), KEPT_D1),
    space: changed(baseline.space, doRows(spaceStorage), KEPT_DO),
    registry: changed(baseline.registry, doRows(registryStorage), new Set()),
    spacesKv: [...spacesKv.keys()],
    portalKv: [...portalKv.keys()],
    r2: [...r2.keys()],
    external: [...external],
  });
  const NONE = { d1: {}, space: {}, registry: {}, spacesKv: [], portalKv: [], r2: [], external: [] };
  const count = (storage: DOStorage, sql: string) => storage.sql.exec<{ n: number }>(sql).toArray()[0]!.n;
  const complete = () => ({
    status: status(),
    receipts: (db.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type = 'space.provisioned'").get() as { n: number }).n,
    members: count(spaceStorage, "SELECT COUNT(*) AS n FROM space_members"),
    definitions: count(spaceStorage, "SELECT COUNT(*) AS n FROM agent_definitions"),
    installs: count(registryStorage, "SELECT COUNT(*) AS n FROM instances"),
    external: external.size,
  });
  return { db, env, state, operations, provision, status, residue, NONE, complete, spaceStorage };
}

const COMPLETE = { status: "active", receipts: 1, members: 1, definitions: 1, installs: 1, external: 1 };

describe("D21-06 all-or-nothing provisioning", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("emits one receipt when the Space becomes active", async () => {
    const h = await harness();
    const receipt = await h.provision();
    expect(receipt).toMatchObject({ spaceId: SPACE, tenantId: TENANT, spaceTypeId: "workspace" });
    expect(h.complete()).toEqual(COMPLETE);
    const row = h.db.db.prepare("SELECT tenant_id, resource_id, actor_id, metadata_json FROM audit_log WHERE event_type = 'space.provisioned'").get() as Record<string, string>;
    expect(row).toMatchObject({ tenant_id: TENANT, resource_id: SPACE, actor_id: USER });
    expect(JSON.parse(row["metadata_json"]!)).toMatchObject({ spaceTypeId: "workspace", steps: receipt!.steps });
  });

  it.each(["before", "after"] as const)("leaves no rows when any single step fails %s it takes effect", async (mode) => {
    const clean = await harness();
    clean.state.armed = true;
    await clean.provision();
    const labels = [...clean.operations];
    expect(labels.length).toBeGreaterThan(20);

    const failures: unknown[] = [];
    let rolledBack = 0;
    for (let at = 0; at < labels.length; at++) {
      const h = await harness();
      h.state.armed = true;
      h.state.fault = { at, mode };
      const error = await h.provision().then(() => null, (e: Error) => e);
      if (error) {
        rolledBack++;
        const residue = h.residue();
        // A failure before the lease is held changes nothing, so the Space is still waiting.
        const okStatus = ["error", "provisioning"].includes(h.status());
        // A lease that could not be released expires on its own.
        if (labels[at]!.startsWith("d1 DELETE FROM space_provisioning_leases")) delete residue.d1["space_provisioning_leases"];
        if (!okStatus || JSON.stringify(residue) !== JSON.stringify(h.NONE)) failures.push({ step: labels[at], status: h.status(), residue });
      } else if (h.status() !== "active" || h.complete().receipts !== 1 || h.complete().members !== 1 || h.complete().installs !== 1) {
        failures.push({ step: labels[at], survived: h.complete() });
      }
    }
    expect(failures).toEqual([]);
    expect(rolledBack).toBeGreaterThan(10);
  }, 120_000);

  it("a redelivered message creates no duplicate", async () => {
    const h = await harness();
    await h.provision();
    await h.provision();
    expect(h.complete()).toEqual(COMPLETE);
  });

  it("succeeds on retry after a rolled-back attempt", async () => {
    const h = await harness();
    h.state.down.add("space-types-record-install");
    await expect(h.provision()).rejects.toThrow();
    h.state.down.clear();
    await h.provision();
    expect(h.complete()).toEqual(COMPLETE);
  });

  it.each([
    ["space_bot", "spaces DELETE /spaces/space-abcdef12/space-bot"],
    ["install_record", "spaces DELETE /internal/space-types-record-install/workspace"],
    ["custom_provisioner", "hook deprovision"],
  ])("records a failed %s cleanup and redelivers it", async (step, label) => {
    const h = await harness();
    // Fail activation, the last step, so every earlier step has to be undone.
    h.state.down.add("d1 batch");
    h.state.down.add(label);
    await expect(h.provision()).rejects.toThrow();
    const rows = () => h.db.db.prepare("SELECT step FROM provisioner_cleanup_outbox").all().map((r) => (r as { step: string }).step);
    expect(rows()).toEqual([step]);
    h.state.down.clear();
    await retryCleanupOutbox(h.env, Date.now() + 24 * 3600_000);
    expect(rows()).toEqual([]);
    expect(h.residue()).toEqual(h.NONE);
  });
});
