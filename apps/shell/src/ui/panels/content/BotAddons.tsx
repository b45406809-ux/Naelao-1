"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import {
  callProjectExtensionStorageUsage, getProjectExtensionAgentMaintenance, grantProjectExtensionAgentMaintenance, hasReviewableProjectExtensionResources, installRuntime, listChannelExtensionInstallations, listContainerInstallations, listRuntimeCatalogue,
  recoverStagedProjectExtensionUpdate, removeChannelExtension, revokeProjectExtensionAgentMaintenance, setProjectExtensionEnabled, type ContainerInstallation,
} from "@/lib/api";
import { Bar, Button, Failed, Loading, Menu, More, Note, Pill, Row, Rows, Select, Switch, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { Later } from "../machines/shared";
import { useAct, type Scope } from "../bots/parts";
import { Versions } from "../reach/channels/Addons";
import { AddonAccess } from "./AddonAccess";
import { runtimeChoices, setupWords, type RuntimeChoice } from "./addon-access";
import { botApps, niceName, readStorage } from "./addons";

type Where = Scope & { botId: string };

/** Add-ons one bot has for itself: on or off, what they may use and spend, and who may suggest settings. */
export function BotAddons({ spaceId, session }: Scope) {
  const { bots } = useShell();
  const [botId, setBotId] = React.useState(bots[0]?.id ?? "");
  if (!botId) return <span className="n-grey">Add-ons of a single bot show here once you have one.</span>;
  return <>
    {bots.length > 1 && <Select aria-label="Which bot" value={botId} onChange={(event) => setBotId(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select>}
    <List key={botId} spaceId={spaceId} session={session} botId={botId} />
  </>;
}

const NONE = { installations: [] as ContainerInstallation[] };
function List({ spaceId, session, botId }: Where) {
  const { say, confirm } = useFeedback();
  const { busy, error: problem, act } = useAct();
  const { data, error, reload } = useLoad(async () => {
    const [channels, others] = await Promise.all([
      listChannelExtensionInstallations(spaceId, botId, session),
      // Paused and unfinished ones are only shown to people who may manage this bot.
      listContainerInstallations(spaceId, session, botId, true).then((all) => ({ ...all, manage: true })).catch(async () => ({ ...await listContainerInstallations(spaceId, session, botId).catch(() => NONE), manage: false })),
    ]);
    const own = others.installations.filter((item) => item.instance.instance_id && item.instance.project_id === botId && ["active", "disabled", "staging"].includes(item.instance.status));
    const names = new Map(channels.map((item) => [item.instance_id, item.name]));
    const rest = own.filter((item) => !names.has(item.instance.instance_id!));
    for (const { instance, manifest } of rest) names.set(instance.instance_id!, manifest.name ?? niceName(instance.extension_id));
    return { manage: others.manage, rest, list: [...names].map(([id, name]) => ({ id, name, other: rest.find((item) => item.instance.instance_id === id), full: own.find((item) => item.instance.instance_id === id), apps: own.filter((item) => item.instance.instance_id === id).flatMap((item) => botApps(item, botId)) })) };
  }, [spaceId, session, botId]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const finish = (id: string) => act(id, async () => {
    const result = await recoverStagedProjectExtensionUpdate(spaceId, botId, id, session).catch((cause: unknown) => { throw cause instanceof Error && /No staged update/.test(cause.message) ? new Error("There is no update to finish. Allow what it asks for, or remove it and add it again.") : cause; });
    if (!result.installed) throw new Error(result.message ?? "The update could not be finished. Try again.");
    await reload();
  }, "The update is finished");
  return <>
    {data.list.length === 0 && <span className="n-grey">This bot has no add-ons of its own. You add them under Channels.</span>}
    {data.list.map(({ id, name, other, full, apps }) => { const status = other?.instance.status, wants = full?.manifest.resourceRequirements ?? [], version = other?.manifest.bundle?.version, distrusted = other?.instance.publisher_trusted === false; return (
      <Later key={id} title={name}>
        {other && data.manage && <>
          <Row title={setupWords(other.instance.status, wants)} sub={version && `version ${version}`}>
            {status === "staging" ? <Button size="small" tone="line" busy={busy === id} onClick={() => void finish(id)}>Finish the update</Button>
              : <Switch label={`${name} is on`} on={status === "active"} disabled={Boolean(busy) || (distrusted && status !== "active")} onChange={(on) => void act(id, async () => { await setProjectExtensionEnabled(spaceId, botId, id, session, on); await reload(); }, on ? `${name} is on` : `${name} is paused`)} />}
            <Menu label={`More for ${name}`} items={[{ label: "Remove", icon: "trash", bad: true, onSelect: () => confirm({ title: `Remove ${name}?`, text: "This bot can't use it any more, and its accounts are disconnected.", yes: "Remove", red: true, run: async () => { await removeChannelExtension(spaceId, botId, id, session); await reload(); say(t("t.isRemoved", { name })); } }) }]} />
          </Row>
          {status === "staging" && <p className="n-small n-grey">Setting it up was interrupted, so the bot can&apos;t use it yet.</p>}
          {distrusted && <Note tone="warn">Its maker is no longer trusted here, so it can&apos;t start new work.</Note>}
          {problem && <Note tone="bad">{problem}</Note>}
        </>}
        {data.manage && hasReviewableProjectExtensionResources(wants) && <AddonAccess spaceId={spaceId} session={session} botId={botId} installId={id} name={name} requirements={wants} />}
        <Suggesters spaceId={spaceId} session={session} botId={botId} installId={id} />
        {apps.map((app) => <Room key={app.appId} spaceId={spaceId} session={session} botId={botId} installId={id} {...app} />)}
        {other && data.manage && version && status !== "staging" && <Versions where={{ spaceId, session, projectId: botId }} onChange={reload} item={{ instance_id: id, extension_id: other.instance.extension_id, version, release_version: other.instance.release_version ?? null, generation: other.instance.generation, manifest_sha256: other.instance.manifest_sha256, permissions: other.manifest.declaredPermissions ?? [], capabilities: other.manifest.capabilityRequirements ?? [] }} />}
      </Later>); })}
    {data.manage && <More title="Give it a computer of its own"><Computers spaceId={spaceId} session={session} botId={botId} installed={data.rest} onAdded={reload} /></More>}
  </>;
}

/** Ready-made computers this bot can run programs on. The plan is checked again when one is added. */
function Computers({ spaceId, session, botId, installed, onAdded }: Where & { installed: ContainerInstallation[]; onAdded: () => Promise<void> }) {
  const { confirm, say } = useFeedback();
  const { data, error, reload } = useLoad(() => listRuntimeCatalogue(spaceId, session, botId), [spaceId, session, botId]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const choices = runtimeChoices(data.images, new Set(installed.filter((item) => item.instance.status === "active").map((item) => item.instance.extension_id)));
  const used = installed.reduce((sum, item) => sum + (item.manifest.containers?.length ?? 0), 0), limit = data.installed_slots_per_workspace;
  const add = (item: RuntimeChoice) => confirm({ title: `Add ${item.name} to this bot?`, text: `The bot can then run programs on it, with ${item.size}. Running it may use credits.`, yes: "Add it", run: async () => {
    const result = await installRuntime(spaceId, session, item.id, { scope: "PROJECT_SHARED", projectId: botId });
    if (result.status === "promotion_confirmation_required") throw new Error("The whole Space already has this one, set up another way. Change it under Computers.");
    await onAdded(); say(t("t.isAdded", { name: item.name }));
  } });
  if (!choices.length) return <span className="n-grey">There are none to add here right now.</span>;
  return <>
    <Rows>{choices.map((item) => <Row key={item.id} title={item.name} sub={item.state === "plan" ? "Not part of your plan" : [item.about, item.size].filter(Boolean).join(" ")}>
      {item.state === "added" ? <Pill tone="green">Added</Pill> : item.state === "ready" && <Button size="small" tone="line" disabled={used >= limit} onClick={() => add(item)}>Add</Button>}</Row>)}</Rows>
    <span className="n-small n-grey">{used} of {limit} in use. A paused one still counts, so remove one to make room.</span>
  </>;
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
