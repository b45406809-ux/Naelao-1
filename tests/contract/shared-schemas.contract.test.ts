import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EVENTS_QUEUE_TYPES, EventsQueueMessageSchema, NotifyRequestSchema, ProvisionMessageSchema, StreamTicketValueSchema,
} from "@naelao/types/contracts";
import { isProvisionMessage } from "../../workers/provisioner/src/message-contract.js";
import { queue as eventsQueue } from "../../workers/workflows/src/queue-consumer.js";
import spacesWorker from "../../workers/spaces/src/index.js";
import { ProductUserDO } from "../../workers/spaces/src/do/ProductUserDO.js";
import { BuilderAccountDO } from "../../workers/spaces/src/do/BuilderAccountDO.js";
import { SpaceTypeRegistryDO } from "../../workers/spaces/src/do/SpaceTypeRegistryDO.js";
import { createPendingErasureRequest } from "../../workers/spaces/src/erasure-request-state.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { makeStatefulDoNamespace } from "../unit/helpers/fake-do-namespace.js";
import { balancedGroup, objectLiteralKeys, read, sourceFiles } from "./helpers/repo";

// NQA05 slice 2: shared zod contracts in packages/types/src/contracts.ts. Real producer output is parsed with them,
// and the hand-written consumer validators are compared to them differentially (same verdict on a corpus).
// Type-level "both existing declarations are assignable to/from the schema type" lives in
// tests/contract/types/assignability.typetest.ts (run with `tsc -p tests/contract/tsconfig.json`).

const mig = (name: string) => readFileSync(join(__dirname, "../../infra/migrations", name), "utf8");
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const NOW = "2026-11-30T00:00:00.000Z";

// ── StreamTicketValue ─────────────────────────────────────────────────────────────────────────────────
describe("StreamTicketValueSchema: real /internal/stream-tickets/issue output <-> consume", () => {
  it("the KV value the issue route really writes parses, and consume accepts exactly that value", async () => {
    const productMigration = readFileSync(new URL("../../infra/migrations/0156_product_registry.sql", import.meta.url), "utf8");
    const db = createFakeD1([
      `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', name TEXT NOT NULL DEFAULT '', spacetype_id TEXT NOT NULL DEFAULT 'launchpad', config_json TEXT NOT NULL DEFAULT '{}', parent_space_id TEXT, product_slug TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), created_by TEXT)`,
      productMigration,
      "CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, suspended_at TEXT, deleted_at TEXT, security_generation INTEGER NOT NULL DEFAULT 0)",
    ]);
    const kv = new Map<string, string>();
    const env = {
      PLATFORM_SECRET: "s", ENVIRONMENT: "test", PLATFORM_DB: db,
      BUILDER_ACCOUNT_DO: makeStatefulDoNamespace(BuilderAccountDO), PRODUCT_USER_DO: makeStatefulDoNamespace(ProductUserDO),
      SPACE_TYPE_REGISTRY_DO: makeStatefulDoNamespace(SpaceTypeRegistryDO),
      NAELAO_CONFIG_KV: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); } },
    };
    await db.prepare("INSERT INTO spaces (id, tenant_id, status, name, product_slug) VALUES ('prod-1','tenant-1','active','Acme','prod-1')").run();
    await db.prepare("INSERT INTO product_end_users (product_space_id, end_user_id, security_generation) VALUES ('prod-1','user-42',3)").run();
    const { getDOName } = await import("@naelao/crypto");
    const stub = env.PRODUCT_USER_DO.get(env.PRODUCT_USER_DO.idFromName(await getDOName("produser", "prod-1:user-42", "tenant-1", "s")));
    const opened = await (await stub.fetch(new Request("http://do/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ security_generation: 3 }) }))).json() as { session_token: string };
    const call = (path: string, body: object) => spacesWorker.fetch(new Request(`https://spaces${path}`, {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-platform-secret": "s" }, body: JSON.stringify(body),
    }), env as never, execCtx);

    const issued = await (await call("/internal/stream-tickets/issue", { productId: "prod-1", endUserId: "user-42", sessionToken: opened.session_token })).json() as { ticket: string };
    expect(kv.size).toBe(1);
    const stored = JSON.parse([...kv.values()][0] as string);
    expect(StreamTicketValueSchema.parse(stored)).toEqual({ tenant_id: "tenant-1", security_generation: 3 });
    const consumed = await (await call("/internal/stream-tickets/consume", { productId: "prod-1", endUserId: "user-42", ticket: issued.ticket })).json();
    expect(consumed).toEqual({ valid: true, tenant_id: "tenant-1" });
  });

  it("rejects the D-009 bare-tenant value and malformed generations", () => {
    for (const bad of ["tenant-1", {}, { tenant_id: "t" }, { tenant_id: "", security_generation: 0 }, { tenant_id: "t", security_generation: -1 },
      { tenant_id: "t", security_generation: 1.5 }, { tenant_id: "t", security_generation: "1" }, { tenant_id: "t", security_generation: 0, extra: 1 }]) {
      expect(StreamTicketValueSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  // FINDING (low): POST /spaces/:id/sessions/stream-ticket (spaces/src/index.ts:4645) stores the BARE tenant id for every
  // non-`product_end_user` role. The only redeemer (router SSE auth -> /internal/stream-tickets/consume) JSON-parses the
  // value, so those tickets can never be redeemed. Pinned so a fix (or a second redeemer) updates this test.
  it("non-product roles still get a bare-tenant ticket value that the only redeemer cannot parse (pinned)", () => {
    expect(read("workers/spaces/src/index.ts")).toContain("let payload: string = tenantId;");
    expect(StreamTicketValueSchema.safeParse("tenant-1").success).toBe(false);
  });
});

// ── NotifyRequest ─────────────────────────────────────────────────────────────────────────────────────
describe("NotifyRequestSchema: every /internal/notify producer sends only declared fields", () => {
  const known = Object.keys(NotifyRequestSchema.shape);
  const producers = sourceFiles("workers").filter((f) => !f.startsWith("workers/notifications/") && read(f).includes("/internal/notify"));

  it("finds the producers", () => {
    expect(producers.length).toBeGreaterThanOrEqual(6);
  });

  it("each JSON body literal built next to a `/internal/notify` call uses only schema fields", () => {
    const unknown: string[] = [];
    let literals = 0;
    for (const file of producers) {
      const src = read(file);
      for (const m of src.matchAll(/\/internal\/notify/g)) {
        const stringify = src.indexOf("JSON.stringify(", m.index as number);
        if (stringify < 0 || stringify - (m.index as number) > 1500) continue;
        const open = stringify + "JSON.stringify(".length;
        if (!/^\s*\{/.test(src.slice(open, open + 40))) continue; // body built elsewhere
        literals++;
        for (const key of objectLiteralKeys(src, open)) if (!known.includes(key)) unknown.push(`${file}: ${key}`);
      }
    }
    expect(literals).toBeGreaterThanOrEqual(3);
    expect(unknown).toEqual([]);
  });

  it("the consumer's declared body type and the schema list the same fields", () => {
    const consumer = read("workers/notifications/src/index.ts");
    const at = consumer.indexOf("let body:", consumer.indexOf('app.post("/internal/notify"'));
    const body = balancedGroup(consumer, at);
    const declared = [...body.matchAll(/^\s*([a-z_]+)\??:/gm)].map((m) => m[1] as string);
    expect(declared.sort()).toEqual([...known].sort());
  });

  it("accepts a representative real request and rejects an invented field or bad notification_id", () => {
    expect(NotifyRequestSchema.safeParse({ channel: "email", to: "a@b.co", subject: "s", body: "b", notification_id: "n:1" }).success).toBe(true);
    expect(NotifyRequestSchema.safeParse({ channel: "email", spaceId: "x" }).success).toBe(false);
    expect(NotifyRequestSchema.safeParse({ notification_id: "bad id!" }).success).toBe(false);
  });
});

// ── ProvisionMessage ──────────────────────────────────────────────────────────────────────────────────
describe("ProvisionMessageSchema <-> provisioner isProvisionMessage (differential)", () => {
  const base = { type: "space_provision", spaceId: "sp_1", tenantId: "t_1", spaceTypeId: "launchpad", spaceName: "My Space", requestedAt: NOW };
  const corpus: unknown[] = [
    base, { ...base, templateId: "tpl", blueprintId: "bp.1", templateIds: ["a", "b"], userId: "user_1" },
    { ...base, type: "space_deprovision" }, { ...base, type: "space_deprovision", templateId: "x".repeat(500), templateIds: "junk" },
    { ...base, type: "other" }, { ...base, spaceId: ".." }, { ...base, spaceId: "has space" }, { ...base, tenantId: "" },
    { ...base, spaceTypeId: "Launchpad" }, { ...base, spaceTypeId: "1abc" }, { ...base, spaceName: "" }, { ...base, spaceName: "x".repeat(257) },
    { ...base, requestedAt: "x".repeat(65) }, { ...base, userId: "bad\nuser" }, { ...base, templateId: "" },
    { ...base, blueprintId: "bad id" }, { ...base, templateIds: Array.from({ length: 101 }, () => "t") }, { ...base, templateIds: [""] },
    { ...base, spaceId: undefined, space_id: "sp_1" }, { ...base, tenantId: undefined, tenant_id: "t_1" }, [], null, "text",
  ];
  corpus.forEach((value, i) => {
    it(`case ${i}: same verdict (${JSON.stringify(value)?.slice(0, 70)})`, () => {
      expect(ProvisionMessageSchema.safeParse(value).success).toBe(isProvisionMessage(value));
    });
  });

  it("the schema's field set equals both hand-written declarations (spaces create-space.ts, provisioner message-contract.ts)", () => {
    const shape = [...new Set([
      ...Object.keys((ProvisionMessageSchema.options[0] as { shape: object }).shape),
      ...Object.keys((ProvisionMessageSchema.options[1] as { shape: object }).shape),
      "templateId", "blueprintId", "templateIds", // deprovision strips these; they exist on the provision member
    ])].sort();
    const fromSource = (file: string) => {
      const src = read(file);
      return [...balancedGroup(src, src.indexOf("export interface ProvisionMessage")).matchAll(/^\s*([A-Za-z]+)\??:/gm)].map((m) => m[1] as string).sort();
    };
    expect(fromSource("workers/spaces/src/create-space.ts")).toEqual(shape);
    expect(fromSource("workers/provisioner/src/message-contract.ts")).toEqual(shape);
  });

  it("the producer's literal (create-space.ts `const provisionMessage`) only writes schema fields", () => {
    const src = read("workers/spaces/src/create-space.ts");
    const keys = objectLiteralKeys(src, src.indexOf("const provisionMessage: ProvisionMessage = {"));
    const allowed = Object.keys((ProvisionMessageSchema.options[0] as { shape: object }).shape);
    expect(keys.filter((k) => !allowed.includes(k))).toEqual([]);
  });
});

// ── EventsQueueMessage ────────────────────────────────────────────────────────────────────────────────
describe("EventsQueueMessageSchema: real producer output parses; schema and queue-consumer agree on a corpus", () => {
  const dunning = {
    type: "dunning", version: 1, workflow_id: `dunning-${"a".repeat(64)}`, provider: "lemon_squeezy", subscriptionId: "sub_1",
    providerEventId: "evt_1", providerUpdatedAt: null, scope: "platform_subscription", orgId: "org_1",
  };
  const kb = { type: "kb.ingest", docId: "d1", spaceId: "s1", tenantId: "t1", projectId: "p1", r2Key: "staging/x", title: "T", contentType: "text", requiredRoleRank: 30, allowedUserIds: ["u1"] };
  const erasure = { type: "data.erasure", orgId: "org_1", requestedBy: "user_1", reason: "gdpr", requestId: "req-1" };
  const provisioned = { type: "space.provisioned", spaceId: "s1", tenantId: "t1", orgId: "o1", timestamp: NOW };
  const erased = { type: "org.erased", orgId: "o1", requestedBy: "u1", timestamp: NOW };
  const provision = { type: "space.provision", spaceId: "s1", tenantId: "t1", spaceTypeId: "launchpad", orgId: "o1" };

  it("the schema covers exactly the event types the queue consumer switches on", () => {
    const consumer = read("workers/workflows/src/queue-consumer.ts");
    const handled = [...consumer.matchAll(/case "([a-z._]+)":/g)].map((m) => m[1] as string).sort();
    expect([...EVENTS_QUEUE_TYPES].sort()).toEqual(handled);
  });

  it("data.erasure: the real spaces producer (createPendingErasureRequest) emits a parseable message", async () => {
    const db = createFakeD1([mig("0025_gdpr_requests.sql"), mig("0118_gdpr_erasure_outbox.sql")]);
    const sent: unknown[] = [];
    const ok = await createPendingErasureRequest(db as never, { send: async (m: unknown) => { sent.push(m); } } as never, { id: "req-1", tenantId: "org_1", userId: "user_1", reason: "gdpr" });
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(EventsQueueMessageSchema.parse(sent[0])).toEqual(erasure);
  });

  it("static producer literals (workflows, knowledge) write fields the schema declares", () => {
    const check = (file: string, anchor: string, sample: Record<string, unknown>) => {
      const src = read(file);
      const at = src.indexOf(anchor);
      expect(at, `${file} ${anchor}`).toBeGreaterThan(-1);
      const keys = objectLiteralKeys(src, at);
      expect(keys.sort(), file).toEqual(Object.keys(sample).filter((k) => keys.includes(k)).sort());
      expect(keys.filter((k) => !(k in sample))).toEqual([]);
      expect(EventsQueueMessageSchema.safeParse(Object.fromEntries(keys.map((k) => [k, sample[k]]))).success, `${file} message`).toBe(true);
    };
    check("workers/workflows/src/workflows/SpaceProvisioningWorkflow.ts", "const eventPayload = {", provisioned);
    check("workers/workflows/src/workflows/DataErasureWorkflow.ts", 'EVENTS_QUEUE.send({\n        type: "org.erased"', erased);
    check("workers/knowledge/src/index.ts", 'EVENTS_QUEUE.send({\n        type: "kb.ingest"', kb);
  });

  const corpus: Array<[string, unknown]> = [
    ["dunning", dunning], ["kb.ingest", kb], ["kb.ingest minimal", { ...kb, requiredRoleRank: undefined, allowedUserIds: undefined }],
    ["data.erasure", erasure], ["space.provisioned", provisioned], ["org.erased", erased],
    ["dunning bad workflow_id", { ...dunning, workflow_id: "bad" }], ["dunning bad version", { ...dunning, version: 2 }],
    ["kb.ingest missing r2Key", { ...kb, r2Key: undefined }], ["kb.ingest rank 51", { ...kb, requiredRoleRank: 51 }],
    ["kb.ingest rank -1", { ...kb, requiredRoleRank: -1 }], ["kb.ingest acl not array", { ...kb, allowedUserIds: "u1" }],
    ["kb.ingest acl 101", { ...kb, allowedUserIds: Array.from({ length: 101 }, () => "u") }],
    ["data.erasure bad requestId", { ...erasure, requestId: "bad id" }], ["data.erasure no reason", { ...erasure, reason: undefined }],
    ["data.erasure long reason", { ...erasure, reason: "x".repeat(2001) }], ["data.erasure empty orgId", { ...erasure, orgId: "" }],
    ["unknown type", { type: "invoice.paid" }],
  ];
  for (const [label, body] of corpus) {
    it(`same verdict for ${label}`, async () => {
      const msg = { id: "m1", body, ack: vi.fn(), retry: vi.fn() };
      const env = {
        PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "s1" }) }) }) },
        SPACE_PROVISIONING: { create: async () => undefined, get: async () => ({}) }, DATA_ERASURE: { create: async () => undefined, get: async () => ({}) },
        KB_INGESTION: { create: async () => undefined, get: async () => ({}) }, DUNNING: { create: async () => undefined, get: async () => ({}) },
      };
      const quiet = [vi.spyOn(console, "warn").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "info").mockImplementation(() => {})];
      await eventsQueue({ messages: [msg] } as never, env as never);
      quiet.forEach((s) => s.mockRestore());
      expect(EventsQueueMessageSchema.safeParse(body).success).toBe(msg.ack.mock.calls.length === 1);
    });
  }

  it("`space.provision` (consumer case) has no producer anywhere in the repo (dead branch, pinned)", () => {
    const producers = [...sourceFiles("workers"), ...sourceFiles("packages")].filter((f) =>
      f !== "workers/workflows/src/queue-consumer.ts" && f !== "packages/types/src/contracts.ts" && /["']space\.provision["']/.test(read(f)));
    expect(producers).toEqual([]);
    expect(EventsQueueMessageSchema.safeParse(provision).success).toBe(true);
  });
});
