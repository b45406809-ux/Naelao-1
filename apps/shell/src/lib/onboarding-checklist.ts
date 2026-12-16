// 11.G3: onboarding checklist state. The steps are the path to "a useful bot in under three minutes"; the caller
// supplies done flags from real account state, this only summarises them.

export interface OnboardingStep {
  id: "create_bot" | "first_message" | "add_knowledge" | "connect_channel" | "invite_member";
  label: string;
  done: boolean;
  optional?: boolean;
}

export interface OnboardingSummary {
  done: number;
  total: number;
  percent: number;
  next: OnboardingStep | null;
  complete: boolean;
}

// Only required steps decide completion; optional steps are shown but never block "all set".
export function summarizeOnboarding(steps: readonly OnboardingStep[]): OnboardingSummary {
  const required = steps.filter((step) => !step.optional);
  const done = required.filter((step) => step.done).length;
  const total = required.length;
  const percent = total === 0 ? 100 : Math.round((done / total) * 100);
  const next = steps.find((step) => !step.done) ?? null;
  return { done, total, percent, next, complete: total > 0 && done === total };
}

export const DEFAULT_ONBOARDING_STEPS: readonly Omit<OnboardingStep, "done">[] = [
  { id: "create_bot", label: "Create a bot" },
  { id: "first_message", label: "Send it a first message" },
  { id: "add_knowledge", label: "Add a document it can answer from", optional: true },
  { id: "connect_channel", label: "Connect a channel", optional: true },
  { id: "invite_member", label: "Invite a teammate", optional: true },
];

// Builds the checklist from what the account actually has. `bots` carries only the fields needed to
// tell the space's own bot (role "space") apart from bots a person created.
export interface OnboardingAccountState {
  bots: readonly { role?: string | null }[];
  threadCount: number;
  fileCount: number;
  channelCount: number;
  memberCount: number;
}

export function onboardingStepsFromAccount(state: OnboardingAccountState): OnboardingStep[] {
  const done: Record<OnboardingStep["id"], boolean> = {
    create_bot: state.bots.some((bot) => bot.role !== "space"),
    first_message: state.threadCount > 0,
    add_knowledge: state.fileCount > 0,
    connect_channel: state.channelCount > 0,
    invite_member: state.memberCount > 1,
  };
  return DEFAULT_ONBOARDING_STEPS.map((step) => ({ ...step, done: done[step.id] }));
}
