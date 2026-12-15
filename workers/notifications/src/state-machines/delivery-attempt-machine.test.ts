import { describe, expect, it } from "vitest";
import { pick, seededRandom, terminalStates, validateMachine } from "./machine.js";
import { DELIVERY_ATTEMPT_MACHINE as M, EVENT_TARGETS, type DeliveryEvent, type DeliveryOutcome } from "./delivery-attempt-machine.js";

/** Model of the upsert/UPDATE guards: terminal outcomes are sticky; sync finish needs an in-progress claim. */
function apply(state: { outcome: DeliveryOutcome; inProgress: boolean }, event: DeliveryEvent, target: DeliveryOutcome) {
  if (M.states[state.outcome] === "terminal") return state;
  if (!EVENT_TARGETS[event].includes(target)) return state;
  if (event === "sync_finish") return state.inProgress ? { outcome: target, inProgress: false } : state;
  if (event === "mark_abandoned") return state.inProgress ? { outcome: "attempt_ambiguous" as const, inProgress: false } : state;
  return { outcome: target, inProgress: false };
}

describe("notification_delivery_attempts machine", () => {
  it("is structurally sound; accepted/persisted are the terminal outcomes", () => {
    expect(validateMachine(M)).toEqual([]);
    expect(terminalStates(M).sort()).toEqual(["persisted", "provider_accepted"]);
  });

  it("property: terminal outcomes never change; in-progress claim only resolves via finish/abandon; random redelivery/out-of-order", () => {
    const events = Object.keys(EVENT_TARGETS) as DeliveryEvent[];
    for (let seed = 1; seed <= 300; seed++) {
      const rng = seededRandom(seed);
      let s = { outcome: "attempt_ambiguous" as DeliveryOutcome, inProgress: true };
      let frozen: DeliveryOutcome | null = null;
      for (let i = 0; i < 50; i++) {
        const e = pick(rng, events);
        const target = pick(rng, EVENT_TARGETS.queue_attempt);
        s = apply(s, e, target);
        if (rng() < 0.3) s = apply(s, e, target); // redelivery
        if (frozen) expect(s.outcome).toBe(frozen);
        if (M.states[s.outcome] === "terminal") frozen = s.outcome;
        expect(Object.keys(M.states)).toContain(s.outcome);
        if (s.inProgress) expect(s.outcome).toBe("attempt_ambiguous");
      }
    }
  });
});
