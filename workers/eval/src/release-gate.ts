// D19.M3.4 release gate: decides whether a candidate run (new model, prompt or skill) regresses
// against a baseline run of the same suite. Pure: the CI job or an admin route feeds it two runs.
//
// Rules, in order:
//  1. Judge-errored cases (score null) are excluded from both runs, never counted as 0.
//  2. The candidate needs at least minScoredCases judged cases, or the gate refuses to pass.
//  3. The paired average drop (baseline minus candidate, over cases scored in both) must not
//     exceed maxAverageDrop.
//  4. A case regresses when its score drops by at least perCaseDrop. More than maxRegressedCases
//     regressions fails the gate and names the cases.
// Scores are on the judge's 0-10 scale.

export interface GateCase {
  caseId: string;
  /** Judged score 0-10, or null when the judge failed on this case. */
  score: number | null;
}

export interface GateRun {
  model: string;
  cases: GateCase[];
}

export interface GatePolicy {
  maxAverageDrop: number;
  maxRegressedCases: number;
  minScoredCases: number;
  perCaseDrop: number;
}

/** Ruling: 0.5 points average and no regressed case by default. Cost if wrong: a noisy judge
 *  blocks a good release (raise maxAverageDrop) or a real regression ships (lower it). */
export const DEFAULT_GATE_POLICY: GatePolicy = {
  maxAverageDrop: 0.5,
  maxRegressedCases: 0,
  minScoredCases: 5,
  perCaseDrop: 2,
};

export interface GateResult {
  pass: boolean;
  reason: string;
  baselineAverage: number | null;
  candidateAverage: number | null;
  candidateScored: number;
  judgeErrors: number;
  regressedCases: string[];
}

export function evaluateReleaseGate(
  baseline: GateRun,
  candidate: GateRun,
  policy: GatePolicy = DEFAULT_GATE_POLICY,
): GateResult {
  const candidateById = new Map(candidate.cases.map((c) => [c.caseId, c.score]));
  const candidateScored = candidate.cases.filter((c) => c.score !== null).length;
  const judgeErrors = candidate.cases.length - candidateScored;

  const paired: Array<{ caseId: string; base: number; cand: number }> = [];
  for (const b of baseline.cases) {
    const cand = candidateById.get(b.caseId);
    if (b.score === null || cand === undefined || cand === null) continue;
    paired.push({ caseId: b.caseId, base: b.score, cand });
  }

  const baselineAverage = paired.length ? paired.reduce((s, p) => s + p.base, 0) / paired.length : null;
  const candidateAverage = paired.length ? paired.reduce((s, p) => s + p.cand, 0) / paired.length : null;
  const regressedCases = paired
    .filter((p) => p.base - p.cand >= policy.perCaseDrop)
    .map((p) => p.caseId);

  const base = { baselineAverage, candidateAverage, candidateScored, judgeErrors, regressedCases };

  if (candidateScored < policy.minScoredCases) {
    return { ...base, pass: false, reason: `only ${candidateScored} scored case(s); at least ${policy.minScoredCases} are needed` };
  }
  if (baselineAverage === null || candidateAverage === null) {
    return { ...base, pass: false, reason: "no case was scored in both runs, so there is nothing to compare" };
  }
  const drop = baselineAverage - candidateAverage;
  if (drop > policy.maxAverageDrop) {
    return { ...base, pass: false, reason: `average fell by ${drop.toFixed(2)} (limit ${policy.maxAverageDrop})` };
  }
  if (regressedCases.length > policy.maxRegressedCases) {
    return { ...base, pass: false, reason: `${regressedCases.length} case(s) regressed by at least ${policy.perCaseDrop} points` };
  }
  return { ...base, pass: true, reason: "no regression beyond policy" };
}
