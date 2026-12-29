"use client";

// The helpers people made: who they are, what they may do alone, and making a new one.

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
    const name = open.name ?? "This helper", used = [...bots, ...(spaceBot ? [spaceBot] : [])].filter((bot) => bot.default_agent_id === open.id).length;
    return (
      <div className="n-stack">
        <div className="n-line"><IconButton icon="back" label="All helpers" onClick={() => setOpen(null)} /><BotTile id={open.id} name={name} avatarKey="ribbon:letter:" size={32} /><strong style={{ fontSize: 15 }}>{name}</strong></div>
        {open.description && <p className="n-lead">{open.description}</p>}
        {!admin && <Note>Only a Space admin can change what it may do alone.</Note>}
        <AgentRules spaceId={spaceId} session={session} agentId={open.id} name={name} edit={admin} shared={used} />
        <div>
          <More title={`Try ${name} out`}><Rehearse spaceId={spaceId} session={session} name={name} agentId={open.id} /></More>
          <More title="For builders"><Rows><Row title="Name in requests and activity" sub={open.id} /><Row title="Instructions" sub="Set when it was made. To change them, make a new helper." /></Rows></More>
        </div>
      </div>
    );
  }
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading />;
  const short = (id: string) => id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  const shown = only?.length ? data.filter((agent) => only.includes(agent.id) || only.includes(short(agent.id))) : data;
  return shown.length === 0 ? <Empty title="No helpers yet"><span>A helper does one thing well, like checking prices. Your bots hand it that work.</span><Button tone="line" icon="plus" onClick={() => setMaking(true)}>Make a helper</Button></Empty> : (
    <div className="n-stack">
      <Rows>{shown.map((agent) => <Row key={agent.id} lead={<BotTile id={agent.id} name={agent.name ?? "Helper"} avatarKey="ribbon:letter:" size={30} />} title={agent.name ?? "Unnamed helper"} sub={agent.description} onOpen={() => setOpen(agent)}><IconButton icon="chevronRight" label={`Open ${agent.name ?? "helper"}`} onClick={() => setOpen(agent)} /></Row>)}</Rows>
      <span><Button tone="line" icon="plus" onClick={() => setMaking(true)}>Make a helper</Button></span>
    </div>
  );
}

const MODES = [
  { key: "always_ask", label: "Ask me every time" }, { key: "gate_unless_listed", label: "Ask unless I said it's fine" }, { key: "yolo", label: "Work alone, inside its limits" },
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
  }, `${draft.name.trim()} is ready`);
  const chips = (label: string, items: Array<{ id: string; name: string; about?: string }>, on: string[], change: (next: string[]) => void, none: string) => (
    <div className="n-stack" style={{ gap: 8 }}><span className="n-small n-grey">{label}</span>{items.length ? <span className="n-line" style={{ gap: 6 }}>{items.map((item) => <button key={item.id} type="button" className="n-chip" title={item.about} aria-pressed={on.includes(item.id)} onClick={() => change(flip(on, item.id))}>{item.name}</button>)}</span> : <span className="n-small">{none}</span>}</div>
  );
  if (made) return (
    <div className="n-stack">
      <div className="n-line"><IconButton icon="back" label="All helpers" onClick={onBack} /><strong style={{ fontSize: 15 }}>{draft.name.trim()} is ready</strong></div>
      {made.rejected.length > 0 && <Note tone="warn">It can&apos;t use {made.rejected.map(pretty).join(", ")}.</Note>}
      <Rehearse spaceId={spaceId} session={session} name={draft.name.trim()} agentId={made.id} projectId={forBot || undefined} />
    </div>
  );
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (helperReady(draft)) make(); }}>
      <div className="n-line"><IconButton icon="back" label="All helpers" onClick={onBack} /><strong style={{ fontSize: 15 }}>Make a helper</strong></div>
      <Field label="Name"><Input value={draft.name} maxLength={120} placeholder="Price checker" onChange={(event) => set({ name: event.target.value })} /></Field>
      <Field label="What it does, in one line"><Input value={draft.job} maxLength={300} placeholder="Compares supplier prices" onChange={(event) => set({ job: event.target.value })} /></Field>
      {draft.guided ? <>
        <Field label="What should it know?"><TextArea rows={2} value={draft.expertise} onChange={(event) => set({ expertise: event.target.value })} placeholder="We buy cleaning supplies from three shops" /></Field>
        <Field label="Who is it for, and what should come out?"><TextArea rows={2} value={draft.audience} onChange={(event) => set({ audience: event.target.value })} placeholder="For Rio, a short list with the cheapest shop first" /></Field>
        <Field label="What are the steps?"><TextArea rows={2} value={draft.workflow} onChange={(event) => set({ workflow: event.target.value })} /></Field>
        <Field label="What must it never do, and when should it ask you?"><TextArea rows={2} value={draft.limits} onChange={(event) => set({ limits: event.target.value })} /></Field>
        <p className="n-small n-grey">It uses what your Space knows and asks before it acts. <button type="button" className="n-link" onClick={() => set({ guided: false })}>Write it yourself</button> to give it apps and skills.</p>
      </> : <>
        <Field label="Instructions"><TextArea rows={7} value={draft.instructions} onChange={(event) => set({ instructions: event.target.value })} placeholder="How it should work, and the rules it must follow" /></Field>
        <Field label="How much it does alone"><Select value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>{MODES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</Select></Field>
        <More title="What it can use">{can ? <>
          {chips("Apps", can.apps.map((app) => ({ id: app.id, name: app.name, about: app.summary })), apps, setApps, "No app is connected yet.")}
          {chips("Skills", can.skills.map((skill) => ({ id: skill.name, name: pretty(skill.name), about: skill.description })), skills, setSkills, "No skills to add yet.")}
          {chips("Abilities", can.tools.map((tool) => ({ id: tool.name, name: pretty(tool.name), about: tool.description })), tools, setTools, "Nothing to choose from.")}
          <p className="n-small n-grey">Files, memory and alerts always come with it.</p>
        </> : <Loading rows={2} />}</More>
        <span><button type="button" className="n-link n-small" onClick={() => set({ guided: true })}>Answer a few questions instead</button></span>
      </>}
      <Field label="Who does it help?"><Select value={forBot} onChange={(event) => setForBot(event.target.value)}><option value="">Every bot</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>
      {error && <Note tone="bad">{error}</Note>}
      <span><Button type="submit" tone="dark" busy={busy === "make"} disabled={!helperReady(draft)}>Make it</Button></span>
    </form>
  );
}
