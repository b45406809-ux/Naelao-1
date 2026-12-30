"use client";

import * as React from "react";
import { getActionLimits, listSpaceSharedExtensionApps } from "@/lib/api";
import { canManageSpaceSettings } from "@/lib/roles";
import { Loading, More, PanelHead, Segment, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { AgentRules } from "./bots/AgentRules";
import type { PanelProps } from "./registry";
import { AppActions } from "./work/AppActions";
import { count } from "./work/format";
import { Limits, limitLines } from "./work/Limits";
import { Face, SoftLine, SoftLines, nameOf } from "./work/parts";
import { SpaceRules, usePolicy } from "./work/Policy";
import { actionTitle } from "./work/requests";

function Short({ spaceId, session }: Pick<PanelProps, "spaceId" | "session">) {
  const { policy } = usePolicy({ spaceId, session }), { go } = useShell();
  const limits = useLoad(() => getActionLimits(spaceId, session), [spaceId]);
  if (!policy.data) return policy.error ? <p className="n-grey">The rules did not load.</p> : <div style={{ marginTop: 10 }}><Loading /></div>;
  const { approval_mode: mode, auto_approved_actions: free, ask_before_actions: always = [] } = policy.data;
  const lines = [...limitLines(limits.data ?? {}), ...always.map((name) => `Always ask before: ${actionTitle(name).toLowerCase()}`), ...free.map((name) => `Never ask: ${actionTitle(name).toLowerCase()}`)];
  const open = () => go("approvals/never");
  return <SoftLines><SoftLine onOpen={open}>{mode === "yolo" ? "Bots go ahead inside their limits" : free.length ? `Bots ask first, except for ${count(free.length, "thing")}` : "Bots ask first when a step matters"}</SoftLine>{lines.slice(0, 3).map((line) => <SoftLine key={line} onOpen={open}>{line}</SoftLine>)}{lines.length > 3 ? <SoftLine onOpen={open}>{lines.length - 3} more</SoftLine> : null}</SoftLines>;
}

export default function Rules({ spaceId, session, bot, small }: PanelProps) {
  const { bots, spaceBot, space } = useShell();
  const [tab, setTab] = React.useState<"all" | "limits" | "bots">("all");
  const canEdit = canManageSpaceSettings(true, space?.role);
  const apps = useLoad(async () => small ? [] : (await listSpaceSharedExtensionApps(spaceId, session)).apps.filter((app) => app.status === "active" && app.business_action_apps?.length), [spaceId, small]);
  const everyone = [...(spaceBot ? [spaceBot] : []), ...bots].filter((item) => item.status !== "archived");
  const sameRules = (agentId: string, id: string) => everyone.filter((item) => item.id !== id && item.default_agent_id === agentId).length;
  const one = bot && bot.role !== "space" ? bot : null;

  if (small) return <><PanelHead title="Approval rules" /><Short spaceId={spaceId} session={session} /></>;
  if (one) return (
    <><PanelHead title="Approval rules" lead={`What ${one.name} may do alone.`} />
      <div style={{ marginTop: 12 }}>{one.default_agent_id ? <AgentRules spaceId={spaceId} session={session} agentId={one.default_agent_id} name={one.name} edit={canEdit} shared={sameRules(one.default_agent_id, one.id)} /> : <><p className="n-lead" style={{ marginBottom: 12 }}>{one.name} follows the rules of the whole Space:</p><SpaceRules spaceId={spaceId} session={session} /></>}</div>
      <More title="Limits for every bot"><Limits spaceId={spaceId} session={session} canEdit={canEdit} /></More></>);

  return (
    <>
      <PanelHead title="Approval rules"><Segment label="Which rules" value={tab} onChange={setTab} options={[{ value: "all", label: "All bots" }, { value: "limits", label: "Limits" }, { value: "bots", label: "One bot" }]} /></PanelHead>
      <div style={{ marginTop: 12 }}>
        {tab === "all" ? <><SpaceRules spaceId={spaceId} session={session} />{apps.data?.length ? <div style={{ marginTop: 18 }}><More title="Do something in an add-on yourself"><AppActions spaceId={spaceId} session={session} apps={apps.data} /></More></div> : null}</>
          : tab === "limits" ? <Limits spaceId={spaceId} session={session} canEdit={canEdit} />
            : <><p className="n-lead" style={{ marginBottom: 8 }}>A bot can have its own rules. Without them it follows the ones for all bots.</p>
              {everyone.map((item) => <div key={item.id} style={{ borderTop: "1px solid var(--line)", padding: "4px 0" }}><LazyMore title={<><Face bot={item} />{nameOf(item)}{item.default_agent_id ? null : <span className="n-grey n-small" style={{ fontWeight: 400 }}>Follows the rules for all bots</span>}</>}>
                {item.default_agent_id ? <AgentRules spaceId={spaceId} session={session} agentId={item.default_agent_id} name={nameOf(item)} edit={canEdit} shared={sameRules(item.default_agent_id, item.id)} /> : <p className="n-grey">Choose who answers in the settings of {nameOf(item)} to give it rules of its own.</p>}</LazyMore></div>)}</>}
      </div>
    </>
  );
}
/** Loads what is inside only when it is opened: a Space can have many bots. */
function LazyMore({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return <details className="n-details" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>{title}</summary>{open ? <div style={{ padding: "4px 0 14px" }}>{children}</div> : null}</details>;
}
