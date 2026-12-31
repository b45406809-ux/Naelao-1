// D19.8.7 (D19.M3.4): CI replays committed recorded traces through the trace grader and the release gate.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const GOOD = join(ROOT, "tests/eval-datasets/gate-traces");
const BAD = join(ROOT, "tests/eval-datasets/gate-planted-regression");
const temps: string[] = [];
afterAll(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function gate(...args: string[]) {
  const result = spawnSync(process.execPath, [join(ROOT, "scripts/qa/eval-gate.mjs"), ...args], { cwd: tmpdir(), encoding: "utf8" });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "eval-gate-"));
  temps.push(dir);
  return dir;
}

describe("eval gate script", () => {
  it("passes on the committed traces", () => {
    const result = gate();
    expect(result.output).toContain("PASS");
    expect(result.code).toBe(0);
  });

  it("labels every committed dataset as synthetic or recorded", () => {
    for (const dir of [GOOD, BAD]) {
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
        const suite = JSON.parse(readFileSync(join(dir, file), "utf8")) as { provenance: string };
        expect(["synthetic", "recorded"], file).toContain(suite.provenance);
      }
    }
  });

  it("exits 1 on the planted regression and names the case", () => {
    const result = gate(BAD);
    expect(result.code).toBe(1);
    expect(result.output).toContain("FAIL");
    expect(result.output).toContain("reminder-create");
  });

  it("exits 1 when there is nothing to replay", () => {
    expect(gate(temp()).code).toBe(1);
  });

  it("exits 1 on a malformed check instead of scoring it", () => {
    const dir = temp();
    cpSync(GOOD, dir, { recursive: true });
    const [file] = readdirSync(dir);
    const path = join(dir, file!);
    const suite = JSON.parse(readFileSync(path, "utf8"));
    suite.cases[0].checks = [{ type: "no_such_check" }];
    writeFileSync(path, JSON.stringify(suite));
    const result = gate(dir);
    expect(result.code).toBe(1);
    expect(result.output).toContain("invalid");
  });
});
