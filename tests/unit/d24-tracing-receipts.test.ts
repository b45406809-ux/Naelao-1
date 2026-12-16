import { describe, expect, it } from "vitest";
import { signActionReceipt, verifyActionReceiptChain, type ActionReceipt, type ActionReceiptDraft } from "@naelao/tracing";

// D24.M7 tracing: a signed action-receipt chain verifies end to end and fails on any tampering.

const SECRET_V1 = "receipt-secret-v1-for-tests";
const SECRET_V2 = "receipt-secret-v2-for-tests";
const GENESIS = "0".repeat(64);

function draft(n: number, keyVersion: string): ActionReceiptDraft {
  return {
    tenant_id: "tenant-a",
    space_id: "space-1",
    action_id: `action-${n}`,
    idempotency_key: `idem-${n}`,
    actor_id: "bot-1",
    run_id: "run-1",
    task_id: null,
    worker_id: "worker-1",
    trace_id: "0".repeat(31) + String(n),
    span_id: "1".repeat(16),
    action: "tool.call",
    input_hash: "a".repeat(64),
    output_hash: "b".repeat(64),
    grant_id: null,
    cost_micros: n,
    outcome: "succeeded",
    decision_summary: `step ${n}`,
    created_at: `2026-12-16T00:00:0${n}.000Z`,
    key_version: keyVersion,
  };
}

async function buildChain(count: number, keyFor: (n: number) => { version: string; secret: string }): Promise<ActionReceipt[]> {
  const rows: ActionReceipt[] = [];
  let previous = GENESIS;
  for (let n = 1; n <= count; n += 1) {
    const { version, secret } = keyFor(n);
    const d = draft(n, version);
    const hash = await signActionReceipt(d, previous, secret);
    rows.push({ ...d, prev_hash: previous, receipt_hash: hash });
    previous = hash;
  }
  return rows;
}

describe("action receipt chain (D24-05 tracing)", () => {
  it("verifies a signed chain and reports its length", async () => {
    const rows = await buildChain(3, () => ({ version: "v1", secret: SECRET_V1 }));
    await expect(verifyActionReceiptChain(rows, { v1: SECRET_V1 })).resolves.toEqual({ valid: true, entries: 3 });
  });

  it("names the first receipt whose content was altered", async () => {
    const rows = await buildChain(3, () => ({ version: "v1", secret: SECRET_V1 }));
    rows[1] = { ...rows[1]!, outcome: "failed" };
    await expect(verifyActionReceiptChain(rows, { v1: SECRET_V1 })).resolves.toEqual({
      valid: false,
      entries: 3,
      invalid_action_id: "action-2",
    });
  });

  it("rejects a reordered or truncated chain through the previous-hash link", async () => {
    const rows = await buildChain(3, () => ({ version: "v1", secret: SECRET_V1 }));
    const reordered = [rows[0]!, rows[2]!, rows[1]!];
    expect((await verifyActionReceiptChain(reordered, { v1: SECRET_V1 })).valid).toBe(false);
    expect((await verifyActionReceiptChain(rows.slice(1), { v1: SECRET_V1 })).valid).toBe(false);
  });

  it("fails for a wrong secret and for a key version it does not know", async () => {
    const rows = await buildChain(2, () => ({ version: "v1", secret: SECRET_V1 }));
    expect((await verifyActionReceiptChain(rows, { v1: "another-secret-value-here" })).valid).toBe(false);
    expect((await verifyActionReceiptChain(rows, { v2: SECRET_V1 })).valid).toBe(false);
  });

  it("verifies a chain across a key rotation when both versions are supplied", async () => {
    const rows = await buildChain(4, (n) => (n <= 2 ? { version: "v1", secret: SECRET_V1 } : { version: "v2", secret: SECRET_V2 }));
    await expect(verifyActionReceiptChain(rows, { v1: SECRET_V1, v2: SECRET_V2 })).resolves.toEqual({ valid: true, entries: 4 });
  });
});
