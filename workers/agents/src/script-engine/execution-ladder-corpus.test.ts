import { describe, expect, it } from "vitest";
import shellCompatCorpus from "../../../../tests/fixtures/shell-compat/cases.json";
import { classifyExecutionRoute } from "./execution-ladder.js";

/**
 * D08.8.4 / D08.M1.a: the Execution Ladder classifies the shell-compat corpus without throwing and without
 * escalating ordinary virtual-POSIX commands. Both counts are ratchets: they may only go down.
 */

type CompatCase = { id: string; command: string };
const corpus = shellCompatCorpus as { cases: CompatCase[] };

/** Corpus cases whose classification throws. Baseline before D08.8.4 was 45 (25 array assignments, 20 glob words). */
const MAX_CLASSIFIER_THROWS = 0;
/** Corpus cases routed above Tier 1. Baseline 95 (60 literal `$(`/arithmetic admissions, 35 unknown commands). */
const MAX_TIER6_CASES = 35;
/**
 * D08.8.4 ruling (b) and (c), just-bash active. Measured 2026-12-21: 10 before ruling (c) (all
 * `set -e; if false; then …; fi`); ruling (c) treats shell control words in command position as local syntax, so the
 * measured count is 0 (target ≤ 6, 2 % of 300, met). Flag-off stays at 35 (see MAX_TIER6_CASES).
 */
const MAX_TIER6_CASES_JUST_BASH = 0;

function classifyCorpus() {
  const throwing: string[] = [];
  let tier6 = 0;
  for (const item of corpus.cases) {
    try {
      if (classifyExecutionRoute(item.command).tier > 1) tier6++;
    } catch {
      throwing.push(item.id);
    }
  }
  return { throwing, tier6 };
}

describe("Execution Ladder AST classifier over the shell-compat corpus (D08.8.4)", () => {
  it("the corpus classifier does not throw; the throw count is a ratchet that may only go down", () => {
    const { throwing } = classifyCorpus();
    expect(throwing, "corpus ids whose classification throws").toEqual([]);
    expect(throwing.length).toBeLessThanOrEqual(MAX_CLASSIFIER_THROWS);
  });

  it("safe virtual-POSIX commands with glob words or array assignments stay Tier 1", () => {
    expect(classifyExecutionRoute("printf '%s\\n' g00-*.txt").tier).toBe(1);
    expect(classifyExecutionRoute("printf '%s\\n' g01-?.txt").tier).toBe(1);
    expect(classifyExecutionRoute("items=('v0' 'word 0' 'dollar$0'); printf '%s\\n' \"${items[@]}\"").tier).toBe(1);
    expect(classifyExecutionRoute("items=(a b); printf '%s\\n' x; cat *.txt").tier).toBe(1);
  });

  it("an unparseable shape never lowers the route of a native or unknown command", () => {
    expect(classifyExecutionRoute("printf '%s\\n' g*.txt; make install").tier).toBe(6);
    expect(classifyExecutionRoute("printf '%s\\n' g*.txt; git status").tier).toBe(6);
    expect(classifyExecutionRoute("items=(a b); cargo build").tier).toBe(6);
    expect(classifyExecutionRoute("printf '%s\\n' *.txt; (make)").tier).toBe(6);
    expect(classifyExecutionRoute("printf '%s\\n' *.txt & make").tier).toBe(6);
    expect(classifyExecutionRoute("printf '%s\\n' *.txt; cat <(make)").tier).toBe(6);
    expect(classifyExecutionRoute("printf '%s\\n' *.txt; g*.sh").tier).toBe(6);
  });

  it("quoted native names inside an unparseable command are not commands", () => {
    expect(classifyExecutionRoute("printf 'make install' g*.txt").tier).toBe(1);
    expect(classifyExecutionRoute("printf \"cargo build\" g*.txt").tier).toBe(1);
  });

  it("tier-6 route count over the corpus is a ratchet that may only go down", () => {
    const { tier6 } = classifyCorpus();
    expect(tier6).toBeLessThanOrEqual(MAX_TIER6_CASES);
  });

  it("with just-bash active the tier-6 route count is a ratchet that may only go down (target 2% = 6; measured 0)", () => {
    let tier6 = 0;
    for (const item of corpus.cases) {
      if (classifyExecutionRoute(item.command, { justBash: true }).tier > 1) tier6++;
    }
    expect(tier6).toBeLessThanOrEqual(MAX_TIER6_CASES_JUST_BASH);
  });
});
