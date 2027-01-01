/**
 * D10.M11.8 and M11.9: how many runs, and how many scheduled workflows, an account has working at once. A run over the plan's number waits its turn and starts
 * by itself. Only runs a person started are counted: a Bot asking another Bot inside a run would otherwise wait
 * for its own caller. An account is also the most any one of its Projects can have, so this covers "chats at once
 * in a Project" too.
 */
import { planLimitCheck } from "@naelao/http";
import { traced } from "@naelao/tracing";
import type { AgentsEnv } from "./index.js";

const WAIT_MS = 4 * 60_000;
const POLL_MS = 1_000;
/** ConcurrencyDO frees a slot 30 seconds after its holder stops renewing it. */
const RENEW_MS = 10_000;

export interface SlotTiming { waitMs?: number; pollMs?: number; renewMs?: number }

export async function withPlanRunSlot(env: AgentsEnv, tenantId: string, spaceId: string, run: () => Promise<Response>, timing: SlotTiming = {}, what: "runs" | "workflows" = "runs"): Promise<Response> {
  const plan = env.CONCURRENCY_DO ? await planLimitCheck(env.BILLING_WORKER, env.PLATFORM_SECRET, tenantId, spaceId, what) : null;
  if (!plan) return run();
  const resource = `plan-${what}:${tenantId}:${plan.account}`.replace(/[^A-Za-z0-9._:/-]/g, "_").slice(0, 256);
  const holder = crypto.randomUUID();
  const stub = env.CONCURRENCY_DO!.get(env.CONCURRENCY_DO!.idFromName(resource));
  const ask = async (action: "request" | "renew" | "release" | "cancel", extra: Record<string, unknown> = {}) => {
    const response = await traced(stub).fetch(new Request(`http://concurrency-do/resource-queue/${action}`, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ resource, holder, ...extra }) }));
    return response.ok ? await response.json<{ acquired?: boolean; token?: number; queue_full?: boolean }>() : null;
  };
  const deadline = Date.now() + (timing.waitMs ?? WAIT_MS);
  let token: number | undefined;
  for (;;) {
    let state: Awaited<ReturnType<typeof ask>>;
    try { state = await ask("request", { capacity: Math.max(1, Math.min(plan.limit, 25)), reclaim_expired: true }); }
    catch { state = null; }
    // The queue being unreachable must not stop anyone's chat.
    if (!state) return run();
    if (state.acquired && typeof state.token === "number") { token = state.token; break; }
    if (state.queue_full || Date.now() >= deadline) {
      await ask("cancel").catch(() => undefined);
      return Response.json({ error_code: "plan_limit_reached", message: `${plan.message} Try again when one finishes.` }, { status: 429 });
    }
    await new Promise((resolve) => setTimeout(resolve, timing.pollMs ?? POLL_MS));
  }
  const renewal = setInterval(() => { void ask("renew", { token }).catch(() => undefined); }, timing.renewMs ?? RENEW_MS);
  try {
    return await run();
  } finally {
    clearInterval(renewal);
    await ask("release", { token }).catch(() => undefined);
  }
}
