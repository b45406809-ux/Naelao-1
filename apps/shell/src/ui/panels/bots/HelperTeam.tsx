"use client";

// The helpers people made: who they are, what they may do alone, and making a new one.

import { t } from "@/lib/i18n/screens/bots";
import * as React from "react";
import { createCustomAgent, getAssistantCapabilities, getConnectorStatus, getSkillsDirectory, listAgentDefinitions, type AgentDefinitionSummary } from "@/lib/api";
import { BotTile } from "../../avatar";
import { Button, Empty, Failed, Field, IconButton, Input, Loading, More, Note, Row, Rows, Select, TextArea, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { AgentRules } from "./AgentRules";
import { helperInstructions, helperReady, type HelperDraft } from "./logic";
import { Rehearse, useAct, useRights, type Scope } from "./parts";

const BASE_TOOLS = ["web-search", "knowledge-base", "code-exec", "project-journal"];
const pretty = (name: string) => name.replaceAll(/[-_]/g, " ").replace(/^./, (first) => first.toUpperCase());

export function HelperTeam({ spaceId, session, only, botId }: Scope & { only?: string[] | null | undefined; botId?: string | undefined }) {
  const { admin } = useRights();
  const { bots, spaceBot } = useShell();
  const { data, error, reload } = useLoad(() => listAgentDefinitions(spaceId, session), [spaceId]);
  const [open, setOpen] = React.useState<AgentDefinitionSummary | null>(null);
  const [making, setMaking] = React.useState(false);
  if (making) return <NewHelper spaceId={spaceId} session={session} botId={botId} onBack={() => setMaking(false)} onMade={() => void reload()} />;
  if (open) {
    const name = open.name ?? t("bots.thisHelper"), used = [...bots, ...(spaceBot ? [spaceBot] : [])].filter((bot) => bot.default_agent_id === open.id).length;
    return (
      <div className="n-stack">
        <div className="n-line"><IconButton icon="back" label={t("bots.allHelpers")} onClick={() => setOpen(null)} /><BotTile id={open.id} name={name} avatarKey="ribbon:letter:" size={32} /><strong style={{ fontSize: 15 }}>{name}</strong></div>
        {open.description && <p className="n-lead">{open.description}</p>}
        {!admin && <Note>{t("bots.onlyAdminAlone")}</Note>}
        <AgentRules spaceId={spaceId} session={session} agentId={open.id} name={name} edit={admin} shared={used} />
        <div>
          <More title={t("bots.tryOut", { name })}><Rehearse spaceId={spaceId} session={session} name={name} agentId={open.id} /></More>
          <More title={t("bots.sec.builders")}><Rows><Row title={t("bots.reqName")} sub={open.id} /><Row title={t("bots.instructions")} sub={t("bots.instructions.b")} /></Rows></More>
        </div>
      </div>
    );
  }
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading />;
  const short = (id: string) => id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  const shown = only?.length ? data.filter((agent) => only.includes(agent.id) || only.includes(short(agent.id))) : data;
  return shown.length === 0 ? <Empty title={t("bots.noHelpers")}><span>{t("bots.helperDoes")}</span><Button tone="line" icon="plus" onClick={() => setMaking(true)}>{t("bots.makeHelper")}</Button></Empty> : (
    <div className="n-stack">
      <Rows>{shown.map((agent) => <Row key={agent.id} lead={<BotTile id={agent.id} name={agent.name ?? t("bots.helper")} avatarKey="ribbon:letter:" size={30} />} title={agent.name ?? t("bots.unnamedHelper")} sub={agent.description} onOpen={() => setOpen(agent)}><IconButton icon="chevronRight" label={t("bots.openX", { name: agent.name ?? t("bots.helper.lc") })} onClick={() => setOpen(agent)} /></Row>)}</Rows>
      <span><Button tone="line" icon="plus" onClick={() => setMaking(true)}>{t("bots.makeHelper")}</Button></span>
    </div>
  );
}

const MODES = [
  { key: "always_ask", get label() { return t("bots.ar.always"); } }, { key: "gate_unless_listed", get label() { return t("bots.ar.listed"); } }, { key: "yolo", get label() { return t("bots.mode.yolo"); } },
] as const;

function NewHelper({ spaceId, session, botId, onBack, onMade }: Scope & { botId?: string | undefined; onBack: () => void; onMade: () => void }) {
  const { bots } = useShell();
  const { busy, error, act } = useAct();
  const [draft, setDraft] = React.useState<HelperDraft>({ name: "", job: "", instructions: "", guided: true, expertise: "", audience: "", workflow: "", limits: "" });
  const [forBot, setForBot] = React.useState(botId ?? "");
  const [mode, setMode] = React.useState<(typeof MODES)[number]["key"]>("gate_unless_listed");
  const [tools, setTools] = React.useState<string[]>(BASE_TOOLS);
  const [skills, setSkills] = React.useState<string[]>([]);
  const [apps, setApps] = React.useState<string[]>([]);
  const [made, setMade] = React.useState<{ id: string; rejected: string[] } | null>(null);
  const { data: can } = useLoad(async () => {
    const [caps, directory, connectors] = await Promise.all([getAssistantCapabilities(spaceId, session).catch(() => null), getSkillsDirectory(spaceId, session).catch(() => null), getConnectorStatus(spaceId, session).catch(() => [])]);
    return { tools: caps?.prebuilts ?? [], skills: directory?.skills ?? [], apps: connectors.filter((app) => app.connected) };
  }, [spaceId]);
  const set = (patch: Partial<HelperDraft>) => setDraft((now) => ({ ...now, ...patch }));
  const flip = (list: string[], item: string) => list.includes(item) ? list.filter((one) => one !== item) : [...list, item];
  const make = () => void act("make", async () => {
    const result = await createCustomAgent(spaceId, session, {
      name: draft.name.trim(), ...(draft.job.trim() ? { description: draft.job.trim() } : {}), instructions: helperInstructions(draft), ...(forBot ? { project_id: forBot } : {}),
      // A helper described in plain words stays with what the Space knows and always asks.
      ...(draft.guided ? { prebuilt_scripts: ["knowledge-base"], skills: [], connectors: [], approval_mode: "always_ask" as const } : { prebuilt_scripts: tools, skills, connectors: apps, approval_mode: mode }),
    });
    setMade({ id: result.agent_id, rejected: result.rejected_scripts ?? [] });
    onMade();
  }, t("bots.isReady", { name: draft.name.trim() }));
  const chips = (label: string, items: Array<{ id: string; name: string; about?: string }>, on: string[], change: (next: string[]) => void, none: string) => (
    <div className="n-stack" style={{ gap: 8 }}><span className="n-small n-grey">{label}</span>{items.length ? <span className="n-line" style={{ gap: 6 }}>{items.map((item) => <button key={item.id} type="button" className="n-chip" title={item.about} aria-pressed={on.includes(item.id)} onClick={() => change(flip(on, item.id))}>{item.name}</button>)}</span> : <span className="n-small">{none}</span>}</div>
  );
  if (made) return (
    <div className="n-stack">
      <div className="n-line"><IconButton icon="back" label={t("bots.allHelpers")} onClick={onBack} /><strong style={{ fontSize: 15 }}>{t("bots.isReady", { name: draft.name.trim() })}</strong></div>
      {made.rejected.length > 0 && <Note tone="warn">{t("bots.cantUse", { names: made.rejected.map(pretty).join(", ") })}</Note>}
      <Rehearse spaceId={spaceId} session={session} name={draft.name.trim()} agentId={made.id} projectId={forBot || undefined} />
    </div>
  );
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (helperReady(draft)) make(); }}>
      <div className="n-line"><IconButton icon="back" label={t("bots.allHelpers")} onClick={onBack} /><strong style={{ fontSize: 15 }}>{t("bots.makeHelper")}</strong></div>
      <Field label={t("bots.name")}><Input value={draft.name} maxLength={120} placeholder={t("bots.priceChecker")} onChange={(event) => set({ name: event.target.value })} /></Field>
      <Field label={t("bots.oneLine")}><Input value={draft.job} maxLength={300} placeholder={t("bots.oneLine.ph")} onChange={(event) => set({ job: event.target.value })} /></Field>
      {draft.guided ? <>
        <Field label={t("bots.q.know")}><TextArea rows={2} value={draft.expertise} onChange={(event) => set({ expertise: event.target.value })} placeholder={t("bots.q.know.ph")} /></Field>
        <Field label={t("bots.q.who")}><TextArea rows={2} value={draft.audience} onChange={(event) => set({ audience: event.target.value })} placeholder={t("bots.q.who.ph")} /></Field>
        <Field label={t("bots.q.steps")}><TextArea rows={2} value={draft.workflow} onChange={(event) => set({ workflow: event.target.value })} /></Field>
        <Field label={t("bots.q.never")}><TextArea rows={2} value={draft.limits} onChange={(event) => set({ limits: event.target.value })} /></Field>
        <p className="n-small n-grey">{t("bots.g.lead").split("{link}")[0]}<button type="button" className="n-link" onClick={() => set({ guided: false })}>{t("bots.g.write")}</button>{t("bots.g.lead").split("{link}")[1]}</p>
      </> : <>
        <Field label={t("bots.instructions")}><TextArea rows={7} value={draft.instructions} onChange={(event) => set({ instructions: event.target.value })} placeholder={t("bots.instr.ph")} /></Field>
        <Field label={t("bots.howAlone")}><Select value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>{MODES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</Select></Field>
        <More title={t("bots.canUse")}>{can ? <>
          {chips(t("bots.appsT"), can.apps.map((app) => ({ id: app.id, name: app.name, about: app.summary })), apps, setApps, t("bots.noApp"))}
          {chips(t("bots.skills"), can.skills.map((skill) => ({ id: skill.name, name: pretty(skill.name), about: skill.description })), skills, setSkills, t("bots.noSkills"))}
          {chips(t("bots.abilities"), can.tools.map((tool) => ({ id: tool.name, name: pretty(tool.name), about: tool.description })), tools, setTools, t("bots.noChoose"))}
          <p className="n-small n-grey">{t("bots.alwaysCome")}</p>
        </> : <Loading rows={2} />}</More>
        <span><button type="button" className="n-link n-small" onClick={() => set({ guided: true })}>{t("bots.questions")}</button></span>
      </>}
      <Field label={t("bots.whoHelp")}><Select value={forBot} onChange={(event) => setForBot(event.target.value)}><option value="">{t("bots.everyBot")}</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>
      {error && <Note tone="bad">{error}</Note>}
      <span><Button type="submit" tone="dark" busy={busy === "make"} disabled={!helperReady(draft)}>{t("bots.makeIt")}</Button></span>
    </form>
  );
}
