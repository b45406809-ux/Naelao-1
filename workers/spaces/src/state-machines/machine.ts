/** Minimal data-driven state machine description shared by the NQA06 audits and property tests. */
export type StateKind = "terminal" | "stable" | "transient";

export interface Transition<S extends string, E extends string> {
  event: E;
  from: readonly S[];
  to: S;
  /** Human-readable guard the real code enforces in SQL (documentation + drift tests). */
  guard?: string;
}

export interface MachineSpec<S extends string, E extends string> {
  name: string;
  /** Source of truth for each state's role: terminal (no exits), stable (resting), transient (must be reconciled). */
  states: Readonly<Record<S, StateKind>>;
  /** States a row may be created in. */
  initial: readonly S[];
  transitions: readonly Transition<S, E>[];
  /** Every transient state needs a named reconciler (code path that moves stale rows out). */
  reconcilers: Partial<Record<S, string>>;
}

/** Next state, or null when the event is not allowed from `state` (the real SQL guards no-op). */
export function step<S extends string, E extends string>(spec: MachineSpec<S, E>, state: S, event: E): S | null {
  for (const t of spec.transitions) if (t.event === event && t.from.includes(state)) return t.to;
  return null;
}

export function terminalStates<S extends string, E extends string>(spec: MachineSpec<S, E>): S[] {
  return (Object.keys(spec.states) as S[]).filter((s) => spec.states[s] === "terminal");
}

/** Structural problems in the spec itself (empty array when sound). */
export function validateMachine<S extends string, E extends string>(spec: MachineSpec<S, E>): string[] {
  const problems: string[] = [];
  const known = new Set(Object.keys(spec.states));
  for (const s of spec.initial) if (!known.has(s)) problems.push(`initial state ${s} undeclared`);
  for (const t of spec.transitions) {
    if (!known.has(t.to)) problems.push(`${t.event}: unknown target ${t.to}`);
    for (const f of t.from) {
      if (!known.has(f)) problems.push(`${t.event}: unknown source ${f}`);
      if (spec.states[f] === "terminal" && t.to !== f) problems.push(`${t.event}: leaves terminal state ${f}`);
    }
  }
  for (const s of Object.keys(spec.states) as S[]) {
    if (spec.states[s] === "transient" && !spec.reconcilers[s]) problems.push(`transient state ${s} has no reconciler`);
  }
  return problems;
}

/** Small seeded PRNG (mulberry32) so property tests are reproducible without a dependency. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}
