"use client";

// The first steps of a new Space, read from what the account really has.

import * as React from "react";
import { listAssistantChannels, listAssistantFiles, listSpaceMembers } from "@/lib/api";
import { onboardingStepsFromAccount, summarizeOnboarding, type OnboardingStep } from "@/lib/onboarding-checklist";
import { Icon } from "../../icons";
import { Bar, Button, PanelHead, Row, Rows, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";

export const STEPS: Record<OnboardingStep["id"], { title: string; why: string; go: string; button: string }> = {
  create_bot: { title: "Hire your first bot", why: "Tell it the job in a sentence", go: "agents/new", button: "Hire" },
  first_message: { title: "Ask for something", why: "Any job you would hand to a person", go: "new", button: "Start" },
  add_knowledge: { title: "Give bots something to read", why: "A price list or a how-to is a good start", go: "knowledge", button: "Add" },
  connect_channel: { title: "Link Telegram or WhatsApp", why: "Approve work from your phone", go: "channels", button: "Link" },
  invite_member: { title: "Invite a teammate", why: "Share bots and decisions", go: "members", button: "Invite" },
};

/** Null until the lists are in, so an established Space never sees the steps flash by. */
export function useSetup(): OnboardingStep[] | null {
  const { spaceId, session, bots, threads, threadsReady } = useShell();
  const { data } = useLoad(async () => {
    const [files, channels, members] = await Promise.all([listAssistantFiles(spaceId, session), listAssistantChannels(spaceId, session), listSpaceMembers(spaceId, session)].map((list) => (list as Promise<unknown[]>).then((items) => items.length, () => null)));
    return { files, channels, members };
  }, [spaceId]);
  return React.useMemo(() => data && threadsReady ? onboardingStepsFromAccount({ bots, threadCount: threads.filter((thread) => thread.session_id).length, fileCount: data.files ?? 1, channelCount: data.channels ?? 1, memberCount: data.members ?? 2 }) : null, [data, threadsReady, bots, threads]);
}

export function Welcome({ steps, small }: { steps: OnboardingStep[]; small: boolean }) {
  const { firstName, go } = useShell();
  const { percent } = summarizeOnboarding(steps), done = steps.filter((step) => step.done).length;
  return (
    <>
      <PanelHead title={firstName === "there" ? "Welcome" : `Welcome, ${firstName}`} lead={`${done} of ${steps.length} done. The rest takes a few minutes.`} />
      <div style={{ margin: "16px 0 14px" }}><Bar value={Math.max(percent, done / steps.length * 100)} color="var(--ring-done)" label={`${done} of ${steps.length} steps done`} /></div>
      <Rows>{(small ? steps.filter((step) => !step.done).slice(0, 3) : steps).map((step) => { const { title, why, go: path, button } = STEPS[step.id]; return (
        <Row key={step.id} title={title} sub={why} lead={<span aria-hidden="true" style={{ flex: "none", width: 28, height: 28, borderRadius: "50%", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 600, background: step.done ? "rgba(var(--c-green), .12)" : "var(--soft)", color: step.done ? "var(--t-green)" : "var(--grey)" }}>{step.done ? <Icon name="check" size={15} /> : steps.indexOf(step) + 1}</span>}>
          {step.done ? <span style={{ color: "var(--t-green)", padding: "0 14px" }}>Done</span> : <Button tone="line" onClick={() => go(path)}>{button}</Button>}
        </Row>); })}</Rows>
    </>
  );
}
