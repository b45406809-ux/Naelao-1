import { DurableObject } from "cloudflare:workers";
import {
  AuditSpendGate, emptyAuditSpendState, type AuditSpendState, type AuditSpendStore, type ReserveRequest,
} from "@naelao/billing-core";
import { parseAuditSpendConfig } from "../shared/audit-gate.js";
import { traceClass } from "@naelao/tracing";

interface AuditBudgetEnv { AUDIT_SPEND_CONFIG?: string }
const KEY = "audit-spend-state";

/** Persists the audit ledger in DO storage; every transaction is serialized and rolled back on throw. */
export class DoAuditSpendStore implements AuditSpendStore {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly storage: DurableObjectStorage) {}
  transact<T>(fn: (state: AuditSpendState) => T): Promise<T> {
    const run = this.tail.then(() => this.storage.transaction(async (txn) => {
      const state = (await txn.get<AuditSpendState>(KEY)) ?? emptyAuditSpendState();
      const result = fn(state);
      await txn.put(KEY, state);
      return result;
    }));
    this.tail = run.catch(() => undefined);
    return run;
  }
}

/** One global instance (`idFromName("audit-budget")`): the only budget authority for audit-mode dispatch. */
export class AuditBudgetDO extends DurableObject<AuditBudgetEnv> {
  private readonly store: DoAuditSpendStore;
  constructor(ctx: DurableObjectState, env: AuditBudgetEnv) {
    super(ctx, env);
    this.store = new DoAuditSpendStore(ctx.storage);
  }
  override async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    const op = new URL(request.url).pathname.slice(1);
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; } catch { return Response.json({ error: "invalid_json" }, { status: 400 }); }
    // Config is re-read per call so an operator change (or deletion) takes effect immediately; invalid => deny all.
    const gate = new AuditSpendGate(this.store, parseAuditSpendConfig(this.env.AUDIT_SPEND_CONFIG), Date.now, (e) => console.log(JSON.stringify(e)));
    const id = typeof body.id === "string" ? body.id : "";
    switch (op) {
      case "reserve": return Response.json(await gate.reserve(body as unknown as ReserveRequest));
      case "settle": return Response.json(await gate.settle(id, body.micro as number));
      case "release": return Response.json({ ok: await gate.release(id, String(body.reason ?? "released")) });
      case "mark-unknown": return Response.json({ ok: await gate.markUnknown(id) });
      case "check": return Response.json(await gate.check(String(body.runId ?? "")));
      case "headroom": return Response.json(await gate.headroom(String(body.runId ?? "")) ?? null);
      case "outcome": return Response.json({ outcome: await gate.getOutcome(String(body.key ?? "")) ?? null });
      case "record-outcome": return Response.json({ ok: await gate.recordOutcome(String(body.key ?? ""), { status: Number(body.status), contentType: String(body.contentType ?? ""), body: String(body.body ?? "") }) });
      case "stop": await gate.latchStop(String(body.reason ?? "operator")); return Response.json({ ok: true });
      default: return Response.json({ error: "not_found" }, { status: 404 });
    }
  }
}
traceClass(AuditBudgetDO);
