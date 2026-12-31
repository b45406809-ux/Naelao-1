"use client";

// The first steps of a new Space, read from what the account really has.

import { t } from "@/lib/i18n/screens/people";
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

type StepKey = `people.step.${"bot" | "botWhy" | "hire" | "ask" | "askWhy" | "start" | "read" | "readWhy" | "add" | "link" | "linkWhy" | "linkButton" | "invite" | "inviteWhy" | "inviteButton"}`;
const step = (title: StepKey, why: StepKey, go: string, button: StepKey) => ({ go, get title() { return t(title); }, get why() { return t(why); }, get button() { return t(button); } });
export const STEPS: Record<OnboardingStep["id"], { title: string; why: string; go: string; button: string }> = {
  create_bot: step("people.step.bot", "people.step.botWhy", "agents/new", "people.step.hire"),
  first_message: step("people.step.ask", "people.step.askWhy", "new", "people.step.start"),
  add_knowledge: step("people.step.read", "people.step.readWhy", "knowledge", "people.step.add"),
  connect_channel: step("people.step.link", "people.step.linkWhy", "channels", "people.step.linkButton"),
  invite_member: step("people.step.invite", "people.step.inviteWhy", "members", "people.step.inviteButton"),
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
    <section aria-label={t("people.start.label")} className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(190px, 100%), 1fr))" }}>
      {shown.map((starter) => <button key={starter.id} type="button" className="n-tilebtn" aria-pressed={picked === starter.id} disabled={Boolean(busy)} onClick={() => onPick(starter)}>
        <strong>{starterTitle(starter)}</strong><span className="n-grey n-small">{busy === starter.id ? t("people.start.settingUp") : starter.does}</span></button>)}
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
      {untried && <Rows label={t("people.start.firstTask")}><Row title={t("people.start.try", { name: untried.bot.name })} sub={untried.starter.task}><Button type="button" tone="dark" onClick={() => run(untried)}>{t("people.start.run")}</Button></Row></Rows>}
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
      <PanelHead title={firstName === "there" ? t("people.welcome.title") : t("people.welcome.titleName", { name: firstName })} lead={t("people.welcome.lead", { done, total: steps.length })} />
      {!small && !steps.find((step) => step.id === "first_message")?.done && <div style={{ marginTop: 14 }}><Starters /></div>}
      <div style={{ margin: "16px 0 14px" }}><Bar value={Math.max(percent, done / steps.length * 100)} color="var(--ring-done)" label={t("people.welcome.steps", { done, total: steps.length })} /></div>
      <Rows>{(small ? steps.filter((step) => !step.done).slice(0, 3) : steps).map((step) => { const { title, why, go: path, button } = STEPS[step.id]; return (
        <Row key={step.id} title={title} sub={why} lead={<span aria-hidden="true" style={{ flex: "none", width: 28, height: 28, borderRadius: "50%", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 600, background: step.done ? "rgba(var(--c-green), .12)" : "var(--soft)", color: step.done ? "var(--t-green)" : "var(--grey)" }}>{step.done ? <Icon name="check" size={15} /> : steps.indexOf(step) + 1}</span>}>
          {step.done ? <span style={{ color: "var(--t-green)", padding: "0 14px" }}>{t("people.done")}</span> : <Button tone="line" onClick={() => go(path)}>{button}</Button>}
        </Row>); })}</Rows>
    </>
  );
}
