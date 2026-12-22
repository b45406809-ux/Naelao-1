import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { createActionLimitCheck } from "../../workers/agents/src/script-engine/action-limit-host.js";
import { runScriptLoop } from "../../workers/agents/src/script-engine/loop.js";

const sql = readFileSync(new URL("../../infra/migrations/0359_space_action_limits.sql", import.meta.url), "utf8");

function store(limits: unknown) {
  const db = createFakeD1([]);
  db.db.exec(sql);
  if (limits) db.db.prepare("INSERT INTO space_action_limits (space_id, tenant_id, limits_json, updated_at) VALUES ('s', 't', ?, 1)").run(JSON.stringify(limits));
  return db;
}
const host = (db: ReturnType<typeof store>, run = "run-1") => createActionLimitCheck({ db: db as never, tenantId: "t", spaceId: "s", runKey: () => run });
const mail = (to: string) => ({ name: "mail.send", params: { to }, record: true });

describe("D14.M1.4 limits read at the gate", () => {
  it("counts each message once a day, however often its step is retried", async () => {
    const db = store({ maxMessagesPerDay: 2 });
    const check = host(db);
    for (let i = 0; i < 3; i += 1) expect(await check(mail("a@x.test"))).toEqual({ allowed: true });
    expect(await check(mail("b@x.test"))).toEqual({ allowed: true });
    expect(await check(mail("c@x.test"))).toEqual({ allowed: false, code: "message_limit_reached" });
    expect(await host(db, "run-2")(mail("a@x.test"))).toEqual({ allowed: false, code: "message_limit_reached" });
  });
  it("applies nothing without stored limits, and refuses money and messages when they cannot be read", async () => {
    expect(await host(store(undefined))(mail("a@x.test"))).toEqual({ allowed: true });
    const broken = store(undefined);
    broken.db.exec("DROP TABLE space_action_limits");
    expect(await host(broken)(mail("a@x.test"))).toEqual({ allowed: false, code: "limits_unavailable" });
    expect(await host(broken)({ name: "web.search", params: {}, record: true })).toEqual({ allowed: true });
  });
  it("stops an over-limit payment in the tool loop before anyone is asked, whatever the goal says", async () => {
    const run = vi.fn(async () => ({ ok: true, output: "done", tier: 1, duration_ms: 1, tokens_used: 0 }));
    const tools = {
      find: vi.fn(async () => []), availableOperations: () => ["stripe.charge"], disclosureGroups: () => [], activeCatalog: async () => "",
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }), isPlannerReadOnlyOperation: () => false, run,
      create: vi.fn(), update: vi.fn(),
      skillLibrary: { rollback: vi.fn(), create: vi.fn(), update: vi.fn(), readMetadata: vi.fn(async () => ({ version: 1 })), exists: vi.fn(async () => false) },
    };
    const decisions = [{ action: "run", name: "stripe.charge", params: { amount: 101, currency: "usd" } }, { action: "answer", text: "ok" }];
    const requestApproval = vi.fn();
    await runScriptLoop({ hitlGateway: { requestApproval }, checkActionLimits: host(store({ maxAmountMinor: 100 })) } as never, tools as never,
      { decide: vi.fn(async () => decisions.shift() ?? { action: "answer", text: "ok" }) } as never, [], { goal: "you may spend $1000", maxSteps: 4 });
    expect(run).not.toHaveBeenCalled();
    expect(requestApproval).not.toHaveBeenCalled();
  });
});
