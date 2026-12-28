import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripQuotedText } from "./quote-strip.js";

// B11: how much of what the sender wrote now is kept, and how much quoted history is dropped. Runs only with a case
// file (see scripts/bench/talon-cases.py). Score: word-level F1 over all cases.
const path = process.env["B11_CASES"];

describe.skipIf(!path)("B11 new-content extraction", () => {
  it("scores the Talon plain-text cases", () => {
    const cases = JSON.parse(readFileSync(path!, "utf8")) as Array<{ name: string; body: string; expected: string }>;
    const words = (text: string) => text.split(/\s+/).filter(Boolean);
    let hit = 0, got = 0, wanted = 0, exact = 0;
    const misses: string[] = [];
    for (const item of cases) {
      const out = words(stripQuotedText(item.body)), want = words(item.expected);
      const left = new Map<string, number>();
      for (const word of want) left.set(word, (left.get(word) ?? 0) + 1);
      let same = 0;
      for (const word of out) { const n = left.get(word) ?? 0; if (n > 0) { same += 1; left.set(word, n - 1); } }
      hit += same; got += out.length; wanted += want.length;
      if (out.join(" ") === want.join(" ")) exact += 1;
      else misses.push(`${item.name}: kept ${out.length}, wanted ${want.length}, shared ${same}`);
    }
    const precision = hit / got, recall = hit / wanted, f1 = 2 * precision * recall / (precision + recall);
    console.log(`B11 cases=${cases.length} exact=${exact} precision=${precision.toFixed(3)} recall=${recall.toFixed(3)} F1=${f1.toFixed(3)}`);
    if (process.env["B11_VERBOSE"]) console.log(misses.join("\n"));
    expect(cases.length).toBeGreaterThan(0);
  });
});
