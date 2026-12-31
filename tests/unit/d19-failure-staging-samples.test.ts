// D19.6: the real strings met on staging keep their kind. Too few (16) to say anything about accuracy.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyFailure, type FailureKind } from "@naelao/events";
import { classifyFailureCodeFirst } from "../../packages/analytics-schema/src/index.js";

interface Case { text: string; error_code: string | null; label: FailureKind }
const { cases } = JSON.parse(readFileSync(join(__dirname, "../fixtures/failures/staging-redacted-failures.json"), "utf8")) as { cases: Case[] };

describe("failure classification on real staging strings (D19.8.3)", () => {
  it.each(cases.map((c) => [c.text.slice(0, 60), c] as const))("%s", (_name, c) => {
    expect(classifyFailureCodeFirst({ errorCode: c.error_code, text: c.text, fallback: (t) => classifyFailure(t).kind }).kind).toBe(c.label);
  });
});
