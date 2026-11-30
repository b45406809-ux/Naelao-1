import { describe, expect, it } from "vitest";
import {
  AUDIT_PILOT_SPEND_CONFIG, AuditSpendGate, InMemoryAuditSpendStore, chatReserveMicroUsd, guardedDispatch, sttReserveMicroUsd, usdToMicro,
  type AuditSpendConfig,
} from "./audit-spend-gate.js";

const big = (o: Partial<AuditSpendConfig> = {}): AuditSpendConfig => ({
  run: { maxMicroUsd: 1_000, maxRequests: 100 }, day: { maxMicroUsd: 10_000, maxRequests: 1000 },
  campaign: { maxMicroUsd: 100_000, maxRequests: 10_000 }, maxConcurrent: 100, ...o,
});
const mk = (cfg: AuditSpendConfig | undefined, t = { now: Date.parse("2026-01-01T12:00:00Z") }) => {
  const store = new InMemoryAuditSpendStore();
  return { store, t, gate: new AuditSpendGate(store, cfg, () => t.now) };
};
const req = (i: number | string, max = 100, run = "r1") => ({ runId: run, idempotencyKey: `k${i}`, payloadHash: `h${i}`, maxMicroUsd: max });
function fakeProvider(cost = 50) {
  const p = { dispatches: 0, fn: async () => { p.dispatches++; return { cost }; } };
  return p;
}

describe("audit spend gate", () => {
  it("denies everything when unconfigured or zero budget", async () => {
    for (const cfg of [undefined, null as never, big({ campaign: { maxMicroUsd: 0, maxRequests: 10 } })]) {
      const { gate } = mk(cfg); const p = fakeProvider();
      const r = await guardedDispatch(gate, { request: req(1), dispatch: p.fn, actualMicroUsd: (x) => x.cost });
      expect(r).toEqual({ ok: false, reason: "budget_unconfigured" }); expect(p.dispatches).toBe(0);
    }
  });

  it("50 simultaneous claims on the last budget admit exactly the fit, zero extra dispatches", async () => {
    const { gate } = mk(big({ run: { maxMicroUsd: 300, maxRequests: 100 } })); const p = fakeProvider(100);
    const out = await Promise.all(Array.from({ length: 50 }, (_, i) => guardedDispatch(gate, { request: req(i, 100), dispatch: p.fn, actualMicroUsd: (x) => x.cost })));
    expect(out.filter((o) => o.ok).length).toBeLessThanOrEqual(3);
    expect(p.dispatches).toBe(out.filter((o) => o.ok).length);
    expect(p.dispatches).toBe(3); // sequential settle frees nothing beyond cap: 300 committed
    const after = await guardedDispatch(gate, { request: req("late", 1), dispatch: p.fn, actualMicroUsd: (x) => x.cost });
    expect(after.ok).toBe(false); expect(p.dispatches).toBe(3);
  });

  it("simultaneous reserves without settle admit exactly floor(cap/size)", async () => {
    const { gate } = mk(big({ run: { maxMicroUsd: 1000, maxRequests: 100 } }));
    const rs = await Promise.all(Array.from({ length: 50 }, (_, i) => gate.reserve(req(i, 100))));
    expect(rs.filter((r) => r.ok).length).toBe(10);
  });

  it("enforces the global concurrency cap of 2", async () => {
    const { gate } = mk(big({ maxConcurrent: 2 }));
    const a = await gate.reserve(req(1)), b = await gate.reserve(req(2)), c = await gate.reserve(req(3));
    expect([a.ok, b.ok, c.ok]).toEqual([true, true, false]);
    expect(c).toEqual({ ok: false, reason: "concurrency_cap" });
    if (a.ok) await gate.settle(a.reservationId, 10);
    expect((await gate.reserve(req(4))).ok).toBe(true);
  });

  it("enforces request caps per run, day and campaign", async () => {
    const { gate } = mk(big({ run: { maxMicroUsd: 1e6, maxRequests: 2 } }));
    for (const i of [1, 2]) { const r = await gate.reserve(req(i, 1)); if (r.ok) await gate.release(r.reservationId, "x"); }
    expect(await gate.reserve(req(3, 1))).toEqual({ ok: false, reason: "run_request_cap" }); // attempts counted even if released
    expect((await gate.reserve(req(4, 1, "r2"))).ok).toBe(true);
  });

  it("rolls over the UTC day but keeps campaign and unknown holds", async () => {
    const cfg = big({ day: { maxMicroUsd: 200, maxRequests: 10 }, campaign: { maxMicroUsd: 450, maxRequests: 100 }, run: { maxMicroUsd: 1e6, maxRequests: 100 } });
    const { gate, t } = mk(cfg, { now: Date.parse("2026-01-01T23:59:59Z") });
    const a = await gate.reserve(req(1, 100)); const b = await gate.reserve(req(2, 100));
    expect(a.ok && b.ok).toBe(true);
    if (a.ok) await gate.settle(a.reservationId, 100);
    if (b.ok) await gate.markUnknown(b.reservationId);
    expect(await gate.reserve(req(3, 1))).toEqual({ ok: false, reason: "day_cost_cap" });
    t.now = Date.parse("2026-01-02T00:00:01Z");
    expect((await gate.reserve(req(4, 100))).ok).toBe(true); // new day: only the unknown hold carries (100+100<=200)
    expect(await gate.reserve(req(5, 100))).toEqual({ ok: false, reason: "day_cost_cap" });
  });

  it("campaign cap never resets across UTC days", async () => {
    const { gate, t } = mk(big({ campaign: { maxMicroUsd: 250, maxRequests: 100 }, day: { maxMicroUsd: 1000, maxRequests: 100 }, run: { maxMicroUsd: 1000, maxRequests: 100 } }), { now: Date.parse("2026-01-01T10:00:00Z") });
    const a = await gate.reserve(req(1, 200)); if (a.ok) await gate.settle(a.reservationId, 200);
    t.now = Date.parse("2026-01-05T10:00:00Z");
    expect(await gate.reserve(req(2, 100, "r2"))).toEqual({ ok: false, reason: "campaign_cost_cap" });
    expect((await gate.reserve(req(3, 50, "r2"))).ok).toBe(true);
  });

  it("timeout keeps the reservation as unknown and forbids retry of the same dispatch", async () => {
    const { gate, store } = mk(big());
    const r = await guardedDispatch(gate, { request: req(1, 400), dispatch: async () => { throw new Error("timeout"); }, actualMicroUsd: () => 1 });
    expect(r).toEqual({ ok: false, reason: "dispatch_unknown" });
    expect(Object.values(store.snapshot().reservations)[0]).toMatchObject({ status: "unknown", reservedMicroUsd: 400 });
    expect(await gate.reserve(req(1, 400))).toEqual({ ok: false, reason: "unknown_dispatch_no_retry" });
    expect(await gate.reserve(req(2, 700))).toEqual({ ok: false, reason: "run_cost_cap" }); // 400 still held
    const id = Object.keys(store.snapshot().reservations)[0]!;
    await gate.release(id, "provider_confirmed_nonbillable");
    expect((await gate.reserve(req(2, 700))).ok).toBe(true);
  });

  it("missing receipt stays unknown", async () => {
    const { gate, store } = mk(big());
    const r = await guardedDispatch(gate, { request: req(1), dispatch: async () => ({ cost: undefined as unknown as number }), actualMicroUsd: () => undefined });
    expect(r).toEqual({ ok: false, reason: "no_receipt" });
    expect(Object.values(store.snapshot().reservations)[0]!.status).toBe("unknown");
  });

  it("prices STT per second from clip duration x max price, admitting each retry separately", async () => {
    expect(sttReserveMicroUsd(30.2, 0.0001)).toBe(usdToMicro(31 * 0.0001));
    expect(Number.isNaN(sttReserveMicroUsd(-1, 0.1))).toBe(true);
    const { gate } = mk(big({ run: { maxMicroUsd: 5_000, maxRequests: 10 } }));
    const cost = sttReserveMicroUsd(30, 0.0001); // 3000
    const first = await gate.reserve({ ...req("whisper", cost), kind: "stt" });
    expect(first.ok).toBe(true); if (first.ok) await gate.settle(first.reservationId, cost);
    expect(await gate.reserve({ ...req("qwen", cost), kind: "stt" })).toEqual({ ok: false, reason: "run_cost_cap" });
    expect(chatReserveMicroUsd({ serializedRequestBytes: 1000, maxOutputTokens: 100, inputUsdPerMTokMax: 0.1, outputUsdPerMTokMax: 0.4 })).toBe(140);
  });

  it("overspend latches a global stop and blocks all later dispatch, other runs included", async () => {
    const { gate } = mk(big()); const p = fakeProvider(999);
    const r = await guardedDispatch(gate, { request: req(1, 100), dispatch: p.fn, actualMicroUsd: (x) => x.cost });
    expect(r.ok).toBe(true);
    const next = await guardedDispatch(gate, { request: req(2, 1, "other"), dispatch: p.fn, actualMicroUsd: (x) => x.cost });
    expect(next).toEqual({ ok: false, reason: "global_stop" }); expect(p.dispatches).toBe(1);
  });

  it("idempotent replay never dispatches twice; conflicting payload denied", async () => {
    const { gate } = mk(big()); const p = fakeProvider();
    await guardedDispatch(gate, { request: req(1), dispatch: p.fn, actualMicroUsd: (x) => x.cost });
    const again = await guardedDispatch(gate, { request: req(1), dispatch: p.fn, actualMicroUsd: (x) => x.cost });
    expect(again.ok).toBe(false); expect(p.dispatches).toBe(1);
    expect(await gate.reserve({ ...req(1), payloadHash: "different" })).toEqual({ ok: false, reason: "idempotency_conflict" });
  });

  it("accounting failure denies admission", async () => {
    const gate = new AuditSpendGate({ transact: () => Promise.reject(new Error("db down")) }, big());
    expect(await gate.reserve(req(1))).toEqual({ ok: false, reason: "authority_unavailable" });
  });

  it("pilot config matches spec ceilings", () => {
    expect(AUDIT_PILOT_SPEND_CONFIG).toEqual({ run: { maxMicroUsd: 100_000, maxRequests: 20 }, day: { maxMicroUsd: 1_000_000, maxRequests: 200 }, campaign: { maxMicroUsd: 5_000_000, maxRequests: 1000 }, maxConcurrent: 2 });
  });
});

describe("audit spend gate: pre-step check, headroom and threshold signals (NQA02.3)", () => {
  const cfg = () => big({ run: { maxMicroUsd: 1_000, maxRequests: 100 } });
  it("check() reserves nothing and reports the stopped scope", async () => {
    const { gate, store } = mk(cfg());
    expect(await gate.check("r1")).toEqual({ ok: true });
    expect(Object.keys(store.snapshot().reservations)).toHaveLength(0);
    const a = await gate.reserve(req("a", 1_000)); // fills the run scope exactly
    expect(a.ok).toBe(true);
    expect(await gate.check("r1")).toEqual({ ok: false, reason: "run_cost_cap", scope: "run" });
    expect(await gate.check("other-run")).toEqual({ ok: true }); // run scope only stops that run
    await gate.latchStop("operator");
    expect(await gate.check("other-run")).toEqual({ ok: false, reason: "global_stop", scope: "global" });
    expect((await mk(undefined).gate.check("r1"))).toMatchObject({ ok: false, reason: "budget_unconfigured" });
  });
  it("shared day/campaign exhaustion stops every run", async () => {
    const { gate } = mk(big({ campaign: { maxMicroUsd: 200, maxRequests: 100 } }));
    await gate.reserve(req("a", 200, "r1"));
    expect(await gate.check("r2")).toEqual({ ok: false, reason: "campaign_cost_cap", scope: "campaign" });
  });
  it("headroom exposes spent/held/limit per scope", async () => {
    const { gate } = mk(cfg());
    const a = await gate.reserve(req("a", 300)); const b = await gate.reserve(req("b", 200));
    if (a.ok) await gate.settle(a.reservationId, 120);
    expect(b.ok).toBe(true);
    const h = (await gate.headroom("r1"))!;
    expect(h.run).toMatchObject({ spentMicroUsd: 120, heldMicroUsd: 200, limitMicroUsd: 1_000, requests: 2 });
    expect(h.campaign).toMatchObject({ spentMicroUsd: 120, heldMicroUsd: 200, limitMicroUsd: 100_000 });
  });
  it("emits 50%, 80% and stop once per scope", async () => {
    const events: Array<{ scope: string; threshold: string }> = [];
    const store = new InMemoryAuditSpendStore();
    const gate = new AuditSpendGate(store, cfg(), () => Date.parse("2026-01-01T12:00:00Z"), (e) => events.push({ scope: e.scope, threshold: e.threshold }));
    const r1 = await gate.reserve(req(1, 400));            // 40%: none
    expect(events).toEqual([]);
    await gate.settle((r1 as { reservationId: string }).reservationId, 400); // settle does not re-fire
    await gate.reserve(req(2, 150));                        // 55%
    await gate.reserve(req(3, 300));                        // 85%
    await gate.reserve(req(4, 150));                        // 100%
    await gate.reserve(req(5, 1));                          // denied; no extra events
    const run = events.filter((e) => e.scope === "run:r1").map((e) => e.threshold);
    expect(run).toEqual(["50", "80", "stop"]);
    expect(events.filter((e) => e.scope === "campaign")).toEqual([]); // 1% of campaign
    await gate.latchStop("x"); await gate.latchStop("y");
    expect(events.filter((e) => e.scope === "global")).toEqual([{ scope: "global", threshold: "stop" }]);
  });
});
