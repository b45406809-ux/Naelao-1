"use client";

import * as React from "react";
import { callProjectExtensionStorageUsage, getProjectExtensionAgentMaintenance, grantProjectExtensionAgentMaintenance, listChannelExtensionInstallations, listContainerInstallations, revokeProjectExtensionAgentMaintenance, type ContainerInstallation } from "@/lib/api";
import { Bar, Failed, Loading, Note, Row, Rows, Select, Switch, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { Later } from "../machines/shared";
import { useAct, type Scope } from "../bots/parts";
import { botApps, niceName, readStorage } from "./addons";

type Where = Scope & { botId: string };

/** Add-ons one bot has for itself: who may suggest settings, and how much room they use. */
export function BotAddons({ spaceId, session }: Scope) {
  const { bots } = useShell();
  const [botId, setBotId] = React.useState(bots[0]?.id ?? "");
  if (!botId) return <span className="n-grey">Add-ons of a single bot show here once you have one.</span>;
  return <>
    {bots.length > 1 && <Select aria-label="Which bot" value={botId} onChange={(event) => setBotId(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select>}
    <List key={botId} spaceId={spaceId} session={session} botId={botId} />
  </>;
}

function List({ spaceId, session, botId }: Where) {
  const { data, error, reload } = useLoad(async () => {
    const [channels, others] = await Promise.all([listChannelExtensionInstallations(spaceId, botId, session), listContainerInstallations(spaceId, session, botId).catch(() => ({ installations: [] as ContainerInstallation[] }))]);
    const names = new Map(channels.map((item) => [item.instance_id, item.name]));
    for (const { instance, manifest } of others.installations) if (instance.instance_id && instance.project_id === botId && !names.has(instance.instance_id)) names.set(instance.instance_id, manifest.name ?? niceName(instance.extension_id));
    return [...names].map(([id, name]) => ({ id, name, apps: others.installations.filter((item) => item.instance.instance_id === id).flatMap((item) => botApps(item, botId)) }));
  }, [spaceId, session, botId]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  if (!data.length) return <span className="n-grey">This bot has no add-ons of its own. You add them under Channels.</span>;
  return <>{data.map((item) => <Later key={item.id} title={item.name}>
    <Suggesters spaceId={spaceId} session={session} botId={botId} installId={item.id} />
    {item.apps.map((app) => <Room key={app.appId} spaceId={spaceId} session={session} botId={botId} installId={item.id} {...app} />)}
  </Later>)}</>;
}

/** Helpers that may write a settings draft. An owner still turns it on. */
function Suggesters({ spaceId, session, botId, installId }: Where & { installId: string }) {
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(() => getProjectExtensionAgentMaintenance(spaceId, botId, installId, session), [spaceId, session, botId, installId]);
  if (!data) return failed ? <Failed onRetry={() => void reload()}>{failed}</Failed> : <Loading rows={1} />;
  const gone = data.grants.filter((grant) => !data.eligible_agents.some((agent) => agent.id === grant.agent_id)).map((grant) => ({ id: grant.agent_id, name: "A helper that left" }));
  const people = [...data.eligible_agents, ...gone];
  if (!people.length) return <span className="n-small n-grey">This bot has no helpers that could suggest settings.</span>;
  return <>
    <Rows label="May suggest settings. You still say yes.">{people.map((agent) => { const grant = data.grants.find((item) => item.agent_id === agent.id); return (
      <Row key={agent.id} title={agent.name}><Switch label={`${agent.name} may suggest settings`} on={Boolean(grant)} disabled={Boolean(busy)} onChange={(on) => void act(agent.id, async () => {
        await (on ? grantProjectExtensionAgentMaintenance : revokeProjectExtensionAgentMaintenance)(spaceId, botId, installId, session, { agentId: agent.id, expectedRevision: grant?.revision ?? 0 });
        await reload();
      }, on ? `${agent.name} may suggest settings` : `${agent.name} can't suggest settings now`)} /></Row>); })}</Rows>
    {error && <Note tone="bad">{error}</Note>}
  </>;
}

function Room({ spaceId, session, botId, installId, appId, name }: Where & { installId: string; appId: string; name: string }) {
  const { data } = useLoad(async () => readStorage(await callProjectExtensionStorageUsage(spaceId, botId, appId, installId, session), appId), [spaceId, session, botId, appId, installId]);
  return data ? <><span className="n-small">{name} uses {data.kept}{data.fades ? ". It is erased after 14 days without use." : ""}</span><Bar thin value={data.percent} label={`Space ${name} uses`} /></> : null;
}
