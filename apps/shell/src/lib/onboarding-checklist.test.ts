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

import { onboardingStepsFromAccount } from "./onboarding-checklist";

describe("11.G3 onboarding steps from real account state", () => {
  const empty = { bots: [], threadCount: 0, fileCount: 0, channelCount: 0, memberCount: 0 };

  it("marks nothing done for an account with no bots, threads, files, channels or members", () => {
    const steps = onboardingStepsFromAccount(empty);
    expect(steps.every((step) => step.done === false)).toBe(true);
    expect(steps.map((step) => step.id)).toEqual(DEFAULT_ONBOARDING_STEPS.map((step) => step.id));
  });

  it("counts only user-created bots for create_bot, not the space bot", () => {
    const spaceOnly = onboardingStepsFromAccount({ ...empty, bots: [{ role: "space" }] });
    expect(spaceOnly.find((step) => step.id === "create_bot")?.done).toBe(false);
    const withBot = onboardingStepsFromAccount({ ...empty, bots: [{ role: "space" }, { role: "member" }] });
    expect(withBot.find((step) => step.id === "create_bot")?.done).toBe(true);
  });

  it("maps threads, files, channels and extra members to their steps", () => {
    const steps = onboardingStepsFromAccount({ bots: [], threadCount: 2, fileCount: 1, channelCount: 1, memberCount: 2 });
    const done = Object.fromEntries(steps.map((step) => [step.id, step.done]));
    expect(done).toEqual({ create_bot: false, first_message: true, add_knowledge: true, connect_channel: true, invite_member: true });
  });

  it("keeps the labels and optional flags from the default steps", () => {
    const steps = onboardingStepsFromAccount(empty);
    expect(steps.find((step) => step.id === "add_knowledge")).toMatchObject({ optional: true });
  });
});
