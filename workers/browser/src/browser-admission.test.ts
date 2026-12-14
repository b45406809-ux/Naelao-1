import { describe, expect, it } from "vitest";
import { admitBrowserSession, browserSessionsPerSpace, emptyAdmissionState, releaseBrowserSession, TICKET_TTL_MS, type AdmissionState } from "./browser-admission.js";

const LEASE = 180_000;

describe("per-Space browser admission (spec D08b.4)", () => {
  it("50 parallel sessions from one Space: 5 run, 45 wait in order, none over the cap", () => {
    let state: AdmissionState = emptyAdmissionState();
    const outcomes = Array.from({ length: 50 }, (_, i) => {
      const result = admitBrowserSession(state, `s${i}`, 1_000, LEASE, 5);
      state = result.state;
      return result.decision;
    });
    expect(outcomes.filter((d) => d.admitted)).toHaveLength(5);
    expect(Object.keys(state.holds)).toEqual(["s0", "s1", "s2", "s3", "s4"]);
    expect(outcomes[5]).toEqual({ admitted: false, position: 1, retryAfterSeconds: 5 });
    expect(outcomes[49]).toEqual({ admitted: false, position: 45, retryAfterSeconds: 5 });
  });

  it("a freed slot goes to the head of the queue, not to a late arrival", () => {
    let state: AdmissionState = emptyAdmissionState();
    for (const holder of ["a", "b", "waiting"]) state = admitBrowserSession(state, holder, 0, LEASE, 2).state;
    state = releaseBrowserSession(state, "a", 10);
    const late = admitBrowserSession(state, "late", 20, LEASE, 2);
    expect(late.decision).toEqual({ admitted: false, position: 2, retryAfterSeconds: 5 });
    const head = admitBrowserSession(late.state, "waiting", 30, LEASE, 2);
    expect(head.decision).toEqual({ admitted: true });
    expect(Object.keys(head.state.holds).sort()).toEqual(["b", "waiting"]);
  });

  it("renews a holder's lease on each operation and frees a crashed session's slot when it lapses", () => {
    let state = admitBrowserSession(emptyAdmissionState(), "a", 0, LEASE, 1).state;
    state = admitBrowserSession(state, "a", 100_000, LEASE, 1).state;
    expect(state.holds.a).toBe(280_000);
    expect(admitBrowserSession(state, "b", 279_999, LEASE, 1).decision.admitted).toBe(false);
    // "a" crashed without releasing: its lease lapses and the waiting session gets the slot.
    expect(admitBrowserSession(state, "b", 280_000, LEASE, 1).decision).toEqual({ admitted: true });
  });

  it("drops a queue ticket that stops polling so it cannot block the line", () => {
    let state = admitBrowserSession(emptyAdmissionState(), "a", 0, LEASE, 1).state;
    state = admitBrowserSession(state, "gone", 0, LEASE, 1).state;
    state = admitBrowserSession(state, "next", 1, LEASE, 1).state;
    state = releaseBrowserSession(state, "a", TICKET_TTL_MS + 1);
    expect(admitBrowserSession(state, "next", TICKET_TTL_MS + 1, LEASE, 1).decision).toEqual({ admitted: true });
  });

  it("reads the cap from configuration within 1..50, default 5", () => {
    expect(browserSessionsPerSpace(undefined)).toBe(5);
    expect(browserSessionsPerSpace("12")).toBe(12);
    expect(browserSessionsPerSpace("0")).toBe(5);
    expect(browserSessionsPerSpace("999")).toBe(5);
  });
});
