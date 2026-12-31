"use client";

// The first steps of a new Space, read from what the account really has.

import * as React from "react";
import { activateSpaceTemplate, apiFetch, getMessages, listAssistantChannels, listAssistantFiles, listSpaceMembers, listSpaceTemplates, listThreads } from "@/lib/api";
import { notifyBotListChanged } from "@/lib/bot-list-events";
import { onboardingStepsFromAccount, summarizeOnboarding, type OnboardingStep } from "@/lib/onboarding-checklist";
import { Icon } from "../../icons";
import { roleAtLeast } from "@/lib/roles";
import { Bar, Button, Note, PanelHead, Row, Rows, plainError, useLoad } from "../../kit";
import { opening } from "../../shell/session-common";
import { useShell } from "../../shell/ShellData";
import { STARTERS, starterBots, starterTitle, watchFirstSuccess, type Starter } from "./starters";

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

/** The six starters as buttons. Shows nothing where the built-in templates are switched off. */
export function StarterPicker({ picked, busy, taken = [], onPick }: { picked?: string; busy?: string | null; taken?: readonly string[]; onPick: (starter: Starter) => void }) {
  const { session } = useShell();
  const { data } = useLoad(() => listSpaceTemplates(session).then((items) => new Set(items.filter((item) => item.builtin).map((item) => item.id))), []);
  const shown = STARTERS.filter((starter) => data?.has(starter.id) && !taken.includes(starter.id));
  if (!shown.length) return null;
  return (
    <section aria-label="Starter bots" className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(190px, 100%), 1fr))" }}>
      {shown.map((starter) => <button key={starter.id} type="button" className="n-tilebtn" aria-pressed={picked === starter.id} disabled={Boolean(busy)} onClick={() => onPick(starter)}>
        <strong>{starterTitle(starter)}</strong><span className="n-grey n-small">{busy === starter.id ? "Setting it up…" : starter.does}</span></button>)}
    </section>
  );
}

/** Pick a starter, then run its first task on the sample data. With `more`, the other starters stay on offer. */
export function Starters({ more = false }: { more?: boolean }) {
  const { spaceId, session, space, bots, threads, go } = useShell();
  const [busy, setBusy] = React.useState<string | null>(null), [error, setError] = React.useState("");
  const installed = starterBots(bots);
  const untried = installed.find(({ bot }) => !threads.some((thread) => thread.project_id === bot.id && thread.session_id));
  const run = ({ bot, starter }: (typeof installed)[number]) => {
    opening.set(bot.id, { text: starter.task });
    void watchFirstSuccess({
      answered: async () => {
        const thread = (await listThreads(spaceId, session, { projectId: bot.id })).find((item) => item.session_id);
        return Boolean(thread?.session_id) && (await getMessages(spaceId, thread!.session_id!, session)).some((message) => message.role === "assistant" && message.content.trim());
      },
      record: () => apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/first-success`, { method: "POST", session }),
    });
    go(`bots/${bot.id}/new`);
  };
  const pick = async (starter: Starter) => {
    setBusy(starter.id); setError("");
    try {
      await activateSpaceTemplate(spaceId, starter.id, session);
      notifyBotListChanged({ spaceId, viewerId: session.endUserId });
    } catch (cause) { setError(plainError(cause)); } finally { setBusy(null); }
  };
  const offer = (more || !installed.length) && space?.space_status === "active" && roleAtLeast(space.role, "admin");
  if (!untried && !offer) return null;
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      {untried && <Rows label="Your first task"><Row title={`Try ${untried.bot.name} on the sample data`} sub={untried.starter.task}><Button type="button" tone="dark" onClick={() => run(untried)}>Run</Button></Row></Rows>}
      {offer && <StarterPicker busy={busy} taken={installed.map(({ starter }) => starter.id)} onPick={(starter) => void pick(starter)} />}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

export function Welcome({ steps, small }: { steps: OnboardingStep[]; small: boolean }) {
  const { firstName, go } = useShell();
  const { percent } = summarizeOnboarding(steps), done = steps.filter((step) => step.done).length;
  return (
    <>
      <PanelHead title={firstName === "there" ? "Welcome" : `Welcome, ${firstName}`} lead={`${done} of ${steps.length} done. The rest takes a few minutes.`} />
      {!small && !steps.find((step) => step.id === "first_message")?.done && <div style={{ marginTop: 14 }}><Starters /></div>}
      <div style={{ margin: "16px 0 14px" }}><Bar value={Math.max(percent, done / steps.length * 100)} color="var(--ring-done)" label={`${done} of ${steps.length} steps done`} /></div>
      <Rows>{(small ? steps.filter((step) => !step.done).slice(0, 3) : steps).map((step) => { const { title, why, go: path, button } = STEPS[step.id]; return (
        <Row key={step.id} title={title} sub={why} lead={<span aria-hidden="true" style={{ flex: "none", width: 28, height: 28, borderRadius: "50%", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 600, background: step.done ? "rgba(var(--c-green), .12)" : "var(--soft)", color: step.done ? "var(--t-green)" : "var(--grey)" }}>{step.done ? <Icon name="check" size={15} /> : steps.indexOf(step) + 1}</span>}>
          {step.done ? <span style={{ color: "var(--t-green)", padding: "0 14px" }}>Done</span> : <Button tone="line" onClick={() => go(path)}>{button}</Button>}
        </Row>); })}</Rows>
    </>
  );
}
