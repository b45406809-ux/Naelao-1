// D19.8.3 (T0-8, T0-9): error_code is read before any free-text pattern. A producer's code
// decides the kind; regex classification (packages/events classifyFailure) is only the fallback.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FAILURE_KINDS, classifyFailure } from "@naelao/events";
import {
  FAILURE_ERROR_CODE_KINDS,
  FAILURE_KIND_NAMES,
  classifyFailureCodeFirst,
  errorCodeKind,
} from "../../packages/analytics-schema/src/index.js";

const ROOT = join(__dirname, "../..");
const fallback = (text: string) => classifyFailure(text).kind;

describe("failure classification — error_code table (D19.8.3, T0-8)", () => {
  it("every mapped code maps to a kind in the shared FailureKind vocabulary", () => {
    for (const kind of Object.values(FAILURE_ERROR_CODE_KINDS)) {
      expect(FAILURE_KINDS).toContain(kind);
    }
  });

  it("the schema package's kind list matches the shared FailureKind vocabulary exactly", () => {
    expect([...FAILURE_KIND_NAMES].sort()).toEqual([...FAILURE_KINDS].sort());
  });

  it("every run-classification error_code literal produced by the agent run path has a mapping", () => {
    // Scope: codes whose names carry a cap, quota, rate, context, model or cancel meaning, as
    // written by the run's own failure producers. A new producer of such a code must add a row.
    const producers = [
      "workers/agents/src/do/NaelaoAgentDO.ts",
      "workers/agents/src/workflows/AgentTaskWorkflow.ts",
    ];
    const relevant = /budget|quota|rate_limit|context_length|model_unavailable|cancel|spend_cap|plan_token/;
    const found = new Set<string>();
    for (const file of producers) {
      const source = readFileSync(join(ROOT, file), "utf8");
      for (const m of source.matchAll(/error_code:\s*"([a-z0-9_]+)"/g)) {
        if (relevant.test(m[1]!)) found.add(m[1]!);
      }
    }
    expect(found.size).toBeGreaterThan(0);
    for (const code of found) {
      expect(FAILURE_ERROR_CODE_KINDS, `unmapped error_code ${code}`).toHaveProperty(code);
    }
  });
});

describe("failure classification — code first, text never overrides a code (D19.8.3, T0-9)", () => {
  it("a producer's error_code decides the kind even when the text carries a rate-limit phrase", () => {
    const result = classifyFailureCodeFirst({
      errorCode: "context_length_exceeded",
      text: "429 rate limit exceeded: a tool result said too many requests",
      fallback,
    });
    expect(result).toEqual({ kind: "context_overflow", source: "error_code" });
  });

  it("text that merely mentions a rate limit, with no code and model origin, is never rate_limited", () => {
    // A model or a tool result quoting "rate limit" must not turn the run into a wait.
    const text = "rate limit reached according to the search tool output";
    const kind = classifyFailureCodeFirst({
      errorCode: null,
      text,
      fallback: (t) => classifyFailure(t, undefined, "model").kind,
    }).kind;
    expect(kind).not.toBe("rate_limited");
    expect(kind).toBe("unknown");
  });

  it("an unmapped code falls back to text classification and says so", () => {
    const result = classifyFailureCodeFirst({
      errorCode: "some_new_code_nobody_mapped",
      text: "out of credits for this account",
      fallback,
    });
    expect(result).toEqual({ kind: "quota_exhausted", source: "fallback" });
  });

  it("a mapped plan quota code is classified without reading the text", () => {
    const result = classifyFailureCodeFirst({ errorCode: "plan_token_quota_reached", text: "", fallback });
    expect(result).toEqual({ kind: "plan_quota_exhausted", source: "error_code" });
  });
});

/** Every non-test source file that can write an error_code. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) ? [path] : [];
  });
}

describe("failure classification — every error_code in the repo has a kind (D19.8.3, T0-8)", () => {
  it("maps each error_code literal written anywhere in workers, packages and apps", () => {
    const codes = new Set<string>();
    for (const root of ["workers", "packages", "apps/shell/src"]) {
      for (const file of sources(join(ROOT, root))) {
        for (const m of readFileSync(file, "utf8").matchAll(/(?:error_code|errorCode)["']?\s*[:=]\s*["']([A-Za-z0-9_.-]+)["']/g)) codes.add(m[1]!);
      }
    }
    expect(codes.size).toBeGreaterThan(1000);
    expect([...codes].filter((code) => errorCodeKind(code) === null)).toEqual([]);
  });

  it("a refused-request code decides before the text; an outage-shaped code lets the text speak", () => {
    expect(classifyFailureCodeFirst({ errorCode: "invalid_rate_limit", text: "rate limit must be a number", fallback }))
      .toEqual({ kind: "tool_error", source: "error_code" });
    expect(classifyFailureCodeFirst({ errorCode: "provider_request_failed", text: "429 too many requests", fallback }))
      .toEqual({ kind: "rate_limited", source: "fallback" });
  });

  it("the text classifier agrees with the code table on the plan allowance codes", () => {
    for (const code of ["quota_exceeded", "infra_quota_exceeded", "plan_token_quota_reached"]) {
      expect(classifyFailure(code).kind).toBe(FAILURE_ERROR_CODE_KINDS[code as keyof typeof FAILURE_ERROR_CODE_KINDS]);
    }
  });
});
