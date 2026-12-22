import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { RiskGuardDO } from "./RiskGuardDO.js";

// D14.M7 (D14-15): behind a flag, immutable decisions, honest freeze.
const send = (guard: RiskGuardDO, path: string, method = "POST", body?: unknown) =>
  guard.fetch(new Request(`http://do${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
const order = (id: string) => ({ id, side: "buy", quantity: 1, priceMinor: 100, currentEquityMinor: 100_000, projectedLossMinor: 0 });
const limits = { stopLossBps: 500, maxDrawdownBps: 1000, peakEquityMinor: 100_000 };
const make = (env: Record<string, string>) => new RiskGuardDO({ storage: createDOStorage() } as never, env as never);

describe("RiskGuardDO", () => {
  it("does not evaluate orders unless the flag is on, and still freezes", async () => {
    const guard = make({});
    expect((await send(guard, "/orders/evaluate", "POST", order("a"))).status).toBe(404);
    expect(await (await send(guard, "/emergency-freeze")).json()).toEqual({ frozen: true, ordersMarked: 0 });
  });

  it("says limits are not configured instead of failing", async () => {
    const response = await send(make({ RISK_GUARD_TRADING_ENABLED: "true" }), "/orders/evaluate", "POST", order("a"));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ reason: "limits_not_configured" });
  });

  it("keeps the first decision, counts what a freeze marked, and keeps a freeze made before limits", async () => {
    const guard = make({ RISK_GUARD_TRADING_ENABLED: "true" });
    await send(guard, "/limits", "PUT", limits);
    expect((await send(guard, "/orders/evaluate", "POST", order("a"))).status).toBe(200);
    expect((await send(guard, "/orders/evaluate", "POST", order("a"))).status).toBe(409);
    expect(await (await send(guard, "/emergency-freeze")).json()).toEqual({ frozen: true, ordersMarked: 1 });
    expect(await (await send(guard, "/emergency-freeze")).json()).toEqual({ frozen: true, ordersMarked: 0 });

    const early = make({ RISK_GUARD_TRADING_ENABLED: "true" });
    await send(early, "/emergency-freeze");
    await send(early, "/limits", "PUT", limits);
    expect(await (await send(early, "/orders/evaluate", "POST", order("b"))).json()).toMatchObject({ reason: "emergency_frozen" });
    await send(early, "/unfreeze");
    expect((await send(early, "/orders/evaluate", "POST", order("c"))).status).toBe(200);
  });
});
