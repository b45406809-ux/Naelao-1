// D19.M3.4 (release gate): a candidate model or prompt is blocked when its judged scores regress
// against the baseline run of the same suite. Judge-errored cases (score null) are excluded, never
// counted as 0. Scores are on the judge's 0-10 scale.
import { describe, expect, it } from "vitest";
import { evaluateReleaseGate, DEFAULT_GATE_POLICY, type GateRun } from "../../workers/eval/src/release-gate.js";

function run(model: string, scores: Array<number | null>): GateRun {
  return { model, cases: scores.map((score, i) => ({ caseId: `case-${i + 1}`, score })) };
}

const BASELINE = run("baseline-model", [8, 8, 9, 7, 8, 9, 8, 7, 8, 9]);

describe("eval release gate (D19.M3.4)", () => {
  it("passes an identical candidate", () => {
    const result = evaluateReleaseGate(BASELINE, run("candidate", [8, 8, 9, 7, 8, 9, 8, 7, 8, 9]));
    expect(result.pass).toBe(true);
    expect(result.regressedCases).toEqual([]);
  });

  it("fails a planted regression: every case drops by two points", () => {
    const planted = run("candidate", [6, 6, 7, 5, 6, 7, 6, 5, 6, 7]);
    const result = evaluateReleaseGate(BASELINE, planted);
    expect(result.pass).toBe(false);
    expect(result.reason).toMatch(/average/);
    expect(result.regressedCases.length).toBe(10);
  });

  it("fails when a single case collapses and is named in the result", () => {
    const result = evaluateReleaseGate(BASELINE, run("candidate", [8, 8, 9, 7, 8, 9, 8, 7, 8, 2]));
    expect(result.pass).toBe(false);
    expect(result.regressedCases).toEqual(["case-10"]);
  });

  it("does not count a judge-errored case as a zero", () => {
    const result = evaluateReleaseGate(BASELINE, run("candidate", [8, 8, 9, 7, 8, 9, 8, 7, 8, null]));
    expect(result.pass).toBe(true);
    expect(result.candidateScored).toBe(9);
    expect(result.judgeErrors).toBe(1);
  });

  it("refuses to pass on too few scored cases, because the judge mostly failed", () => {
    const result = evaluateReleaseGate(BASELINE, run("candidate", [8, null, null, null, null, null, null, null, null, null]));
    expect(result.pass).toBe(false);
    expect(result.reason).toMatch(/scored/);
  });

  it("uses an explicit, documented policy", () => {
    expect(DEFAULT_GATE_POLICY).toMatchObject({ maxAverageDrop: 0.5, maxRegressedCases: 0, minScoredCases: 5 });
  });
});

// ── Route wiring: GET /evals/:id/gate (the CI caller) ─────────────────────────
import { mintInternalToken } from "@naelao/http";
import { app } from "../../workers/eval/src/index.js";

const GATE_SECRET = "gate-test-secret";

function gateEnv(runs: Record<string, Array<number | null>>) {
  const db = {
    prepare(sql: string) {
      let vals: unknown[] = [];
      return {
        bind(...v: unknown[]) { vals = v; return this; },
        async first() {
          if (sql.includes("FROM eval_runs")) return vals[0] && runs[vals[0] as string] ? { id: vals[0], space_id: "space-a" } : null;
          if (sql.includes("FROM spaces s")) return { 1: 1 };
          return null;
        },
        async all() {
          if (sql.includes("FROM eval_results")) {
            const scores = runs[vals[0] as string] ?? [];
            return { results: scores.map((score, i) => ({ case_index: i, score })) };
          }
          return { results: [] };
        },
        async run() { return { success: true }; },
      };
    },
    batch() { return Promise.resolve([]); },
  };
  return { ENVIRONMENT: "test", PLATFORM_SECRET: GATE_SECRET, EVAL_LLM_KEY: "k", PLATFORM_DB: db } as never;
}

describe("GET /evals/:id/gate (D19.M3.4 caller)", () => {
  const runs = {
    base: [8, 8, 9, 7, 8, 9, 8, 7, 8, 9],
    same: [8, 8, 9, 7, 8, 9, 8, 7, 8, 9],
    planted: [6, 6, 7, 5, 6, 7, 6, 5, 6, 7],
  };
  const url = (candidate: string) => `/evals/suite-1/gate?baseline_run_id=base&candidate_run_id=${candidate}`;

  it("requires the internal token like every /evals route", async () => {
    const res = await app.request(url("same"), { headers: { "x-naelao-tenant-id": "tenant-a" } }, gateEnv(runs));
    expect(res.status).toBe(403);
  });

  it("passes an identical candidate and fails a planted regression", async () => {
    const token = await mintInternalToken(GATE_SECRET, "tenant-a");
    const headers = { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token };
    const ok = await app.request(url("same"), { headers }, gateEnv(runs));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ pass: true });
    const bad = await app.request(url("planted"), { headers }, gateEnv(runs));
    expect(bad.status).toBe(200);
    expect(await bad.json()).toMatchObject({ pass: false });
  });

  it("returns 404 for a run that does not belong to this suite and tenant", async () => {
    const token = await mintInternalToken(GATE_SECRET, "tenant-a");
    const res = await app.request(url("missing"), {
      headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-internal-token": token },
    }, gateEnv(runs));
    expect(res.status).toBe(404);
  });
});
