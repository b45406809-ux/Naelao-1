import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ WorkflowEntrypoint: class { constructor(_ctx: unknown, public env: unknown) {} } }));
const { ScheduledReminderWorkflow } = await import("./outbound-reminder-workflow.js");

/** A WorkflowStep that stores finished step results, as the runtime does across replays. */
function fakeStep(memo: Map<string, unknown>) {
  return { async do(name: string, config: unknown, work?: () => Promise<unknown>) {
    const fn = (work ?? config) as () => Promise<unknown>;
    if (memo.has(name)) return memo.get(name);
    const value = await fn();
    memo.set(name, value);
    return value;
  } };
}

function harness(options: { dropFirstAnswer?: boolean; contact?: Record<string, unknown> } = {}) {
  const dialled: string[] = [];
  const answers = new Map<string, string>();
  const outcomes: unknown[] = [];
  let drop = options.dropFirstAnswer ?? false;
  const env = {
    SPACES_WORKER: { async fetch(url: string, init?: RequestInit) {
      if (init?.method === "POST") { outcomes.push(JSON.parse(String(init.body))); return Response.json({ ok: true }); }
      expect(url).toContain("/internal/calendar/reminders?");
      return Response.json({ events: [
        { id: "a1", start_at: "2026-12-28T09:00:00Z", client_details: { phone: "+10000000001", reminder_consent: true, ...options.contact } },
        { id: "a2", start_at: "2026-12-28T10:00:00Z", client_details: {} },
      ] });
    } },
    // The calling service dedupes on the key, so a repeated request returns the first outcome.
    VOICE_CALLS: { async fetch(_url: string, init: RequestInit) {
      const key = new Headers(init.headers).get("idempotency-key")!;
      if (!answers.has(key)) { dialled.push(key); answers.set(key, "reschedule_requested"); }
      if (drop) { drop = false; throw new Error("connection lost after the call was accepted"); }
      return Response.json({ response: answers.get(key) });
    } },
  };
  const workflow = new ScheduledReminderWorkflow({} as never, env as never);
  const run = (memo: Map<string, unknown>) => workflow.run({ payload: { spaceId: "s1", tenantId: "t1", from: "2026-12-27T12:00:00Z" } } as never, fakeStep(memo) as never);
  return { run, dialled, outcomes };
}

describe("ScheduledReminderWorkflow (D09.M8.2)", () => {
  // Midday UTC, outside the call window's quiet hours.
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-27T12:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });

  it("rings nobody without recorded consent, or at night where they are", async () => {
    for (const contact of [{ reminder_consent: false }, { timezone: "Pacific/Auckland" }]) {
      const h = harness({ contact });
      await expect(h.run(new Map())).resolves.toMatchObject({ called: 0, skipped: 2 });
      expect(h.dialled).toEqual([]);
    }
  });

  it("dials once when the call was accepted but the step failed and is retried (T0-62)", async () => {
    const h = harness({ dropFirstAnswer: true });
    const memo = new Map<string, unknown>();
    await expect(h.run(memo)).rejects.toThrow(/connection lost/);
    await expect(h.run(memo)).resolves.toEqual({ scanned: 2, called: 1, updated: 1, skipped: 1 });
    expect(h.dialled).toEqual(["reminder:a1:2026-12-28"]);
    expect(h.outcomes).toEqual([{ event_id: "a1", status: "RESCHEDULE_REQUESTED" }]);
  });

  it("counts an appointment with no phone as skipped and repeats nothing on replay (T0-63)", async () => {
    const h = harness();
    const memo = new Map<string, unknown>();
    const first = await h.run(memo);
    expect(await h.run(memo)).toEqual(first);
    expect(first).toMatchObject({ skipped: 1 });
    expect(h.dialled).toHaveLength(1);
    expect(h.outcomes).toHaveLength(1);
  });
});
