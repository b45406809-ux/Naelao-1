import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import billing from "./index.js";

const usageTable = `CREATE TABLE usage_events(trace_id TEXT,
  id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL,
  recorded_at TEXT NOT NULL,event_hash TEXT,schema_version INTEGER,unit TEXT,rate_card_version TEXT,cost_credits INTEGER,
  run_id TEXT,provider TEXT,model_id TEXT,project_id TEXT,payer_kind TEXT,decision TEXT
);`;

describe("billing meter queue consumer", () => {
  it("acks redelivery by canonical event_id without repeating the downstream meter effect", async () => {
    const db = createFakeD1([usageTable, readFileSync(join(__dirname, "../../../infra/migrations/0201_managed_service_meter_outbox.sql"), "utf8")]);
    db.db.prepare("INSERT INTO usage_events(id,org_id,event_type,quantity,recorded_at) VALUES(?,?,?,?,?)").run("usage-row-1", "tenant-a", "llm_tokens", 45, new Date().toISOString());
    const msg = { type: "meter", org_id: "tenant-a", event_id: "usage-row-1", event_type: "llm_tokens", quantity: 45 };
    let acked = 0, retried = 0;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let loggedEffects = 0;
    try {
      await (billing as unknown as { queue(batch: unknown, env: unknown): Promise<void> }).queue({ messages: [msg, msg].map(body => ({ body,
        ack() { acked++; }, retry() { retried++; } })) }, { PLATFORM_DB: db, DUNNING_EVENTS: { async send() {} } });
      loggedEffects = log.mock.calls.length;
    } finally { log.mockRestore(); }
    expect(acked).toBe(2);
    expect(retried).toBe(0);
    expect(loggedEffects).toBe(1);
    expect(db.db.prepare("SELECT event_id,org_id FROM managed_service_meter_deliveries").all()).toEqual([{ event_id: "usage-row-1", org_id: "tenant-a" }]);
    db.db.close();
  });
});

// D20.8.7 (T0-19): ack and retry per kind of billing message.
describe("billing queue contract", () => {
  const run = async (body: unknown, send: () => Promise<void> = async () => {}) => {
    const entry = { body, ack: vi.fn(), retry: vi.fn() };
    const quiet = [vi.spyOn(console, "warn").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {})];
    try {
      await (billing as unknown as { queue(batch: unknown, env: unknown): Promise<void> }).queue({ messages: [entry] },
        { PLATFORM_DB: createFakeD1([usageTable]), DUNNING_EVENTS: { send } });
    } finally { quiet.forEach((spy) => spy.mockRestore()); }
    return entry;
  };

  it.each([
    ["an unknown type", { type: "mystery" }],
    ["a meter event without identity", { type: "meter", org_id: "tenant-a" }],
    ["a meter event that has no usage row", { type: "meter", org_id: "tenant-a", event_id: "missing", event_type: "llm_tokens" }],
    ["a malformed dunning event", { type: "dunning", org_id: "tenant-a" }],
  ])("sends %s towards the dead-letter queue", async (_name, body) => {
    const entry = await run(body);
    expect(entry.retry).toHaveBeenCalledOnce();
    expect(entry.ack).not.toHaveBeenCalled();
  });
});
