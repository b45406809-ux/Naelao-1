import { describe, expect, it, vi } from "vitest";
import {
  approvalPolicyFingerprint,
  buildPreApprovedMap,
  hitlGate,
  stableStringify,
  type ApprovedActionEvidence,
} from "../../workers/agents/src/script-engine/loop.js";

// D14-10 / D14.M1.2.c approval evidence binding. Spec: docs/specs/naelao-master-spec.md lines 5450-5462 (T0-1..T0-3)
// and line 5703 (D14-10). Evidence level: unit, gateway is a fake that records calls.
const FP = approvalPolicyFingerprint("gate_listed", ["mail.send"], undefined, []);
const A = { to: "a@example.invalid", body: "first" };
const B = { to: "b@example.invalid", body: "second" };

function evidence(input: Record<string, unknown>): ApprovedActionEvidence {
  return { actionName: "mail.send", actionInputJson: stableStringify(input), approvalPolicyFingerprint: FP };
}

function gateway(approved: boolean) {
  return {
    requestApproval: vi.fn(async () => ({ approved, pending: !approved, approvalId: "h1", expiresAt: undefined, reason: undefined })),
  };
}

function gate(input: Record<string, unknown>, map: ReadonlyMap<string, ApprovedActionEvidence>, gw: ReturnType<typeof gateway>) {
  return hitlGate("mail.send", input, new Set(["mail.send"]), "gate_listed", new Set(), gw as never, "run-1", "session-1", [], map, FP);
}

describe("D14-10 stableStringify key order", () => {
  it("orders keys by code point, not by locale collation (T0-2)", () => {
    expect(stableStringify({ a: 1, B: 2 })).toBe('{"B":2,"a":1}');
    expect(stableStringify({ é: 1, z: 2 })).toBe('{"z":2,"é":1}');
  });

  it("still treats key order as irrelevant to identity", () => {
    expect(stableStringify({ x: 1, y: { q: 2, p: 3 } })).toBe(stableStringify({ y: { p: 3, q: 2 }, x: 1 }));
  });
});

describe("D14-10 approval evidence keyed by (name, input)", () => {
  it("does not reuse an approval for a different input of the same action (T0-1)", async () => {
    const gw = gateway(false);
    const outcome = await gate(B, buildPreApprovedMap([evidence(A)]), gw);
    expect(outcome.verdict).toBe("pending");
    expect(gw.requestApproval).toHaveBeenCalledTimes(1);
  });

  it("honours two queued approvals for the same action, each for its own input (T0-3)", async () => {
    const gw = gateway(false);
    const map = buildPreApprovedMap([evidence(A), evidence(B)]);
    expect((await gate(A, map, gw)).verdict).toBe("proceed");
    expect((await gate(B, map, gw)).verdict).toBe("proceed");
    expect(gw.requestApproval).not.toHaveBeenCalled();
  });
});
