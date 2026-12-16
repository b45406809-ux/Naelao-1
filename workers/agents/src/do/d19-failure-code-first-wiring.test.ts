// D19.8.3 wiring: run and wake-up failure sites classify by the producer's error_code first and
// only fall back to free-text classification (classifyFailureCodeFirst from @naelao/analytics-schema).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(__dirname, "..", "..", rel), "utf8");

describe("D19.8.3 failure classification call sites", () => {
  const dO = read("src/do/NaelaoAgentDO.ts");
  it("the run-finish and interrupted-run sites no longer classify on text alone", () => {
    expect(dO).not.toMatch(/classifyFailure\(failureText/);
    expect(dO).not.toMatch(/classifyFailure\(errMessage\)/);
    expect(dO).toMatch(/failureKindOf\(failureText, result\.result\?\.error_code/);
    expect(dO).toMatch(/classifyFailureCodeFirst\(\{ errorCode: errorCode/);
  });
  it("the DO imports the code-first classifier", () => {
    expect(dO).toMatch(/import \{[^}]*classifyFailureCodeFirst[^}]*\} from "@naelao\/analytics-schema"/);
  });
  it("the wake-up failure site in index.ts classifies with its response code first", () => {
    const index = read("src/index.ts");
    expect(index).not.toMatch(/failure_kind: classifyFailure\(detail, status\)/);
    expect(index).toMatch(/classifyFailureCodeFirst\(\{ errorCode/);
  });
});
