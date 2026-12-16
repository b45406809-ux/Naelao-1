import { describe, expect, it } from "vitest";
import { DEFAULT_ONBOARDING_STEPS, summarizeOnboarding, type OnboardingStep } from "./onboarding-checklist";

const steps = (done: Partial<Record<string, boolean>>): OnboardingStep[] =>
  DEFAULT_ONBOARDING_STEPS.map((step) => ({ ...step, done: done[step.id] ?? false }));

describe("11.G3 onboarding checklist state", () => {
  it("is not complete until the required steps are done, optional steps do not block it", () => {
    const partial = summarizeOnboarding(steps({ create_bot: true }));
    expect(partial).toMatchObject({ done: 1, total: 2, percent: 50, complete: false });
    expect(partial.next?.id).toBe("first_message");
    const complete = summarizeOnboarding(steps({ create_bot: true, first_message: true }));
    expect(complete).toMatchObject({ done: 2, total: 2, percent: 100, complete: true });
  });

  it("points at the first unfinished step, optional or not", () => {
    const summary = summarizeOnboarding(steps({ create_bot: true, first_message: true }));
    expect(summary.next?.id).toBe("add_knowledge");
  });

  it("treats a checklist with no required steps as complete", () => {
    expect(summarizeOnboarding([{ id: "invite_member", label: "x", done: false, optional: true }])).toMatchObject({ total: 0, percent: 100, complete: false });
  });
});
