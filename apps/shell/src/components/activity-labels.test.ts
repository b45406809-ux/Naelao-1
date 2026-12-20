import { describe, expect, it } from "vitest";
import type { LiveRunStep } from "@/lib/api";
import { stepLabel } from "./ActivityFeed";

// L1: run-step labels are read by the person, so they use plain words. Internal terms (approach
// level codes like "L4", "matching capability", "current state") stay in the trace, not the label.
const step = (phase: string, detail?: string, name?: string) => ({ phase, detail, name, partial: false }) as unknown as LiveRunStep;

describe("step labels (L1)", () => {
  it("uses plain words for each phase", () => {
    expect(stepLabel(step("find"), false)).toBe("Looked for a tool or skill");
    expect(stepLabel(step("observe"), false)).toBe("Checked the situation");
    expect(stepLabel(step("answer"), false)).toBe("Wrote the final answer");
    expect(stepLabel(step("reason", "answer"), false)).toBe("Wrote a reply");
    expect(stepLabel(step("reason", "run"), false)).toBe("Decided to use a tool");
  });

  it("never shows an approach level code in the label", () => {
    expect(stepLabel(step("gate", "L4"), false)).toBe("Picked how to do it");
    expect(stepLabel(step("gate"), false)).toBe("Picked how to do it");
  });

  it("names the tool that ran, unchanged", () => {
    expect(stepLabel(step("run", undefined, "Delegate"), false)).toBe("Ran Delegate");
  });

  it("contains no internal wording", () => {
    const labels = [step("find"), step("observe"), step("gate", "L4"), step("answer"), step("reason", "answer")].map((s) => stepLabel(s, false));
    for (const label of labels) {
      expect(label).not.toMatch(/\bL[0-9]\b|Chose approach|matching capability|current state|Composed/);
    }
  });
});
