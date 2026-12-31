// D19.6 FAIL-CLASS: accuracy >= 95% and unknown <= 3% over 200 labelled failures.
// The corpus is SYNTHETIC (written by hand from provider, gateway and Naelao error shapes, labelled by
// what a person would say happened). It is not the D19.5 corpus of redacted staging error strings, so
// this result says nothing about live accuracy.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyFailure, FAILURE_KINDS, type FailureKind } from "@naelao/events";
import { classifyFailureCodeFirst } from "../../packages/analytics-schema/src/index.js";

interface Case { text: string; label: FailureKind; error_code?: string; status?: number; origin?: "model" }
const corpus = JSON.parse(readFileSync(join(__dirname, "../fixtures/failures/synthetic-labelled-failures.json"), "utf8")) as { note: string; cases: Case[] };

describe("failure classification on the SYNTHETIC labelled corpus (D19.8.3, FAIL-CLASS)", () => {
  it("holds 200 distinct cases, clearly marked synthetic", () => {
    expect(corpus.note).toMatch(/SYNTHETIC/);
    expect(corpus.cases).toHaveLength(200);
    expect(new Set(corpus.cases.map((c) => JSON.stringify([c.text, c.error_code, c.status, c.origin]))).size).toBe(200);
    for (const c of corpus.cases) expect(FAILURE_KINDS).toContain(c.label);
  });

  it("classifies at least 95% correctly with at most 3% unknown", () => {
    const results = corpus.cases.map((c) => ({
      ...c,
      got: classifyFailureCodeFirst({ errorCode: c.error_code ?? null, text: c.text, fallback: (t) => classifyFailure(t, c.status, c.origin).kind }).kind,
    }));
    const wrong = results.filter((r) => r.got !== r.label).map((r) => `${r.label} got ${r.got}: ${r.error_code ?? ""} ${r.text}`);
    const unknown = results.filter((r) => r.got === "unknown").length;
    console.info(`FAIL-CLASS synthetic: ${results.length - wrong.length}/${results.length} correct, ${unknown} unknown`);
    expect(wrong.length, wrong.join("\n")).toBeLessThanOrEqual(results.length * 0.05);
    expect(unknown).toBeLessThanOrEqual(results.length * 0.03);
  });
});
