import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pick, seededRandom, step, terminalStates, validateMachine } from "./machine.js";
import { PATCHABLE_SPACE_STATUSES, SPACE_MACHINE, type SpaceEvent, type SpaceStatus } from "./space-status-machine.js";

const EVENTS = SPACE_MACHINE.transitions.map((t) => t.event);
const STATUSES = Object.keys(SPACE_MACHINE.states) as SpaceStatus[];

interface Model { status: SpaceStatus; ownerSeeded: boolean; creatorKnown: boolean }
type ModelEvent = SpaceEvent | "seed_owner";

/** Pure model of the real code: guards the SQL enforces become explicit conditions here. */
function apply(m: Model, event: ModelEvent): Model {
  if (event === "seed_owner") return m.status === "provisioning" ? { ...m, ownerSeeded: true } : m;
  if (event === "provision_ok" && m.creatorKnown && !m.ownerSeeded) return m; // provisioner refuses to activate owner-less
  const next = step(SPACE_MACHINE, m.status, event);
  if (next === null) return m;
  // rollback removes the owner member again; a retry re-seeds it
  return { ...m, status: next, ownerSeeded: event === "provision_fail" ? false : m.ownerSeeded };
}

describe("Space status machine (data)", () => {
  it("is structurally sound: terminal states have no exits and transient states have reconcilers", () => {
    expect(validateMachine(SPACE_MACHINE)).toEqual([]);
    expect(terminalStates(SPACE_MACHINE)).toEqual(["deleted"]);
  });

  it("every transient state can reach a resting state (nothing is stuck without a way out)", () => {
    for (const start of STATUSES.filter((s) => SPACE_MACHINE.states[s] === "transient")) {
      const seen = new Set<SpaceStatus>([start]);
      const queue = [start];
      let reachesRest = false;
      while (queue.length) {
        const cur = queue.shift()!;
        for (const e of EVENTS) {
          const n = step(SPACE_MACHINE, cur, e);
          if (n && !seen.has(n)) { seen.add(n); queue.push(n); if (SPACE_MACHINE.states[n] !== "transient") reachesRest = true; }
        }
      }
      expect(reachesRest, start).toBe(true);
    }
  });

  it("the D-005 path (new Space -> owner seeded -> active) and D-022 recovery (error -> provisioning -> active) exist", () => {
    let m: Model = { status: "provisioning", ownerSeeded: false, creatorKnown: true };
    for (const e of ["provision_ok"] as const) m = apply(m, e);
    expect(m.status).toBe("provisioning"); // refused without owner
    m = apply(apply(m, "seed_owner"), "provision_ok");
    expect(m.status).toBe("active");
    let r: Model = { status: "error", ownerSeeded: false, creatorKnown: true };
    r = apply(r, "retry_requeue");
    expect(r.status).toBe("provisioning");
    r = apply(apply(r, "seed_owner"), "provision_ok");
    expect(r.status).toBe("active");
  });

  it("holds invariants under 400 random sequences with redelivery and out-of-order events", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rng = seededRandom(seed);
      const events: ModelEvent[] = [...EVENTS, "seed_owner"];
      let m: Model = {
        status: pick(rng, SPACE_MACHINE.initial), ownerSeeded: false, creatorKnown: rng() < 0.8,
      };
      if (m.status === "active") m.ownerSeeded = true; // queue-less create path seeds the owner synchronously
      let sawDeleted = false;
      for (let i = 0; i < 60; i++) {
        const e = pick(rng, events);
        const before = m;
        m = apply(m, e);
        if (rng() < 0.3) m = apply(m, e); // redelivery of the same event
        if (rng() < 0.2) m = apply(m, pick(rng, events)); // out-of-order duplicate of an older event shape
        expect(STATUSES).toContain(m.status);
        if (before.status === "deleted") expect(m.status).toBe("deleted"); // terminal is terminal
        if (m.status === "deleted") sawDeleted = true;
        if (sawDeleted) expect(m.status).toBe("deleted");
        if (m.status === "active" && m.creatorKnown) expect(m.ownerSeeded, `seed ${seed} step ${i}`).toBe(true);
        // a Space never reaches `suspended`/`draft`/`paused` without having been active
      }
    }
  });
});

describe("Space status machine vs source (drift guard)", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  // The rollback's error flip lives in the D21-06 cleanup steps.
  const provisioner = read("../../../provisioner/src/index.ts") + read("../../../provisioner/src/cleanup-outbox.ts");
  const spacesIndex = read("../index.ts");
  const retry = read("../space-reconciler.ts");

  it("provisioner only flips provisioning->active and writes error/provisioning from provisioning|error (D-005)", () => {
    expect(provisioner).toContain("UPDATE spaces SET status = 'active', updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'provisioning'");
    expect(provisioner).toContain("UPDATE spaces SET status = 'error', updated_at = ? WHERE id = ? AND tenant_id = ? AND status IN ('provisioning', 'error')");
    expect(provisioner).toContain("UPDATE spaces SET status = 'provisioning', updated_at = ? WHERE id = ? AND tenant_id = ? AND status IN ('provisioning', 'error')");
    // the owner seed must precede activation
    expect(provisioner.indexOf("seedOwnerMember(env, spaceId, tenantId, userId)"))
      .toBeLessThan(provisioner.indexOf("SET status = 'active', updated_at = ?"));
  });

  it("retry/reconcile only re-enters provisioning from error|provisioning", () => {
    expect(retry).toContain("status IN ('error','provisioning')");
    expect(retry).toContain("UPDATE spaces SET status='provisioning'");
  });

  it("PATCH only writes owner-settable statuses and only from PATCHABLE sources", () => {
    expect(spacesIndex).toContain('["draft", "active", "paused"].includes(body.status)');
    expect(spacesIndex).toContain("PATCHABLE_SPACE_STATUSES.map");
    expect([...PATCHABLE_SPACE_STATUSES].sort()).toEqual(["active", "draft", "paused"]);
    for (const t of SPACE_MACHINE.transitions.filter((x) => x.event.startsWith("owner_set"))) {
      expect([...t.from].sort()).toEqual(["active", "draft", "paused"]);
    }
  });
});
