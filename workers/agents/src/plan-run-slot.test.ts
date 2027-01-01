import { describe, expect, it, vi } from "vitest";

vi.mock("@naelao/http", async (original) => ({ ...await original<typeof import("@naelao/http")>(),
  planLimitCheck: vi.fn(async (billing: unknown) => billing ? { allowed: true, limit: 1, message: "Your plan allows 1 run at once.", account: "sam" } : null) }));
const { holdPlanSlot, withPlanRunSlot } = await import("./plan-run-slot.js");

/** One slot, as ConcurrencyDO's queue answers. */
function queue() {
  let holder: string | undefined;
  const actions: string[] = [];
  const stub = { fetch: async (request: Request) => {
    const action = new URL(request.url).pathname.split("/").pop()!;
    const body = await request.json() as { holder: string };
    actions.push(action);
    if (action === "request") { holder ??= body.holder; return Response.json(holder === body.holder ? { acquired: true, token: 1 } : { acquired: false }); }
    if (action === "release" && holder === body.holder) holder = undefined;
    return Response.json({});
  } };
  return { actions, env: { BILLING_WORKER: {}, PLATFORM_SECRET: "s", CONCURRENCY_DO: { idFromName: () => "id", get: () => stub } } as never };
}
const ok = async () => new Response("ok");
const timing = { pollMs: 1, renewMs: 1_000, waitMs: 500 };

describe("runs at once by plan", () => {
  it("makes the second run wait for the first, then starts it by itself", async () => {
    const { env } = queue();
    const order: string[] = [];
    let finish!: () => void;
    const first = withPlanRunSlot(env, "org", "space", async () => { order.push("first starts"); await new Promise<void>((resolve) => { finish = resolve; }); order.push("first ends"); return new Response(); }, timing);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = withPlanRunSlot(env, "org", "space", async () => { order.push("second starts"); return new Response(); }, timing);
    await new Promise((resolve) => setTimeout(resolve, 10));
    finish();
    await Promise.all([first, second]);
    expect(order).toEqual(["first starts", "first ends", "second starts"]);
  });
  it("refuses with the limit after waiting too long, and frees the slot when a run throws", async () => {
    const { env, actions } = queue();
    await expect(withPlanRunSlot(env, "org", "space", async () => { throw new Error("boom"); }, timing)).rejects.toThrow("boom");
    expect(actions.at(-1)).toBe("release");
    let finish!: () => void;
    const held = withPlanRunSlot(env, "org", "space", async () => { await new Promise<void>((resolve) => { finish = resolve; }); return new Response(); }, timing);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const refused = await withPlanRunSlot(env, "org", "space", ok, { ...timing, waitMs: 5 });
    expect(refused.status).toBe(429);
    await expect(refused.json()).resolves.toMatchObject({ error_code: "plan_limit_reached", message: "Your plan allows 1 run at once. Try again when one finishes." });
    finish();
    await held;
  });
  it("counts nothing when no plan limit applies", async () => {
    const { env, actions } = queue();
    await withPlanRunSlot({ ...(env as object), BILLING_WORKER: undefined } as never, "org", "space", ok);
    expect(actions).toEqual([]);
  });
});

describe("voice calls at once by plan", () => {
  it("is busy for a second call and free again once the first ends", async () => {
    const { env } = queue();
    const first = await holdPlanSlot(env, "org", "space", "calls", { waitMs: 0 });
    expect(first && "release" in first).toBe(true);
    expect(await holdPlanSlot(env, "org", "space", "calls", { waitMs: 0 })).toEqual({ refused: "Your plan allows 1 run at once." });
    if (first && "release" in first) await first.release();
    const third = await holdPlanSlot(env, "org", "space", "calls", { waitMs: 0 });
    expect(third && "release" in third).toBe(true);
    if (third && "release" in third) await third.release();
  });
});
