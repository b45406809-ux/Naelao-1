"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import {
  callProjectExtensionStorageUsage, getProjectExtensionAgentMaintenance, grantProjectExtensionAgentMaintenance, hasReviewableProjectExtensionResources, installRuntime, listChannelExtensionInstallations, listContainerInstallations, listRuntimeCatalogue,
  discardExtensionDraft, draftBuiltInExtension, installExtensionDraft, listExtensionDrafts, recoverStagedProjectExtensionUpdate, removeChannelExtension, revokeProjectExtensionAgentMaintenance, setProjectExtensionEnabled, type ContainerInstallation, type ExtensionDraft,
} from "@/lib/api";
import { Bar, Button, Failed, Loading, Menu, More, Note, Pill, Row, Rows, Select, Switch, useFeedback, useLoad, Field } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { Later } from "../machines/shared";
import { useAct, type Scope } from "../bots/parts";
import { Versions } from "../reach/channels/Addons";
import { AddonAccess } from "./AddonAccess";
import { PublicForms } from "./PublicForms";
import { ExtensionChanges } from "./ExtensionChanges";
import { MemberSite } from "./MemberSite";
import { Sharing } from "./Sharing";
import { runtimeChoices, setupWords, type RuntimeChoice } from "./addon-access";
import { whenWords } from "./jobs";
import { botApps, niceName, readStorage } from "./addons";
import { t as st } from "@/lib/i18n/screens/content";

type Where = Scope & { botId: string };

/** Add-ons one bot has for itself: on or off, what they may use and spend, and who may suggest settings. */
export function BotAddons({ spaceId, session }: Scope) {
  const { bots } = useShell();
  const [botId, setBotId] = React.useState(bots[0]?.id ?? "");
  if (!botId) return <span className="n-grey">{st("content.bot.addonsLater")}</span>;
  return <>
    {bots.length > 1 && <Select aria-label={st("content.whichBot")} value={botId} onChange={(event) => setBotId(event.target.value)}>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select>}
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
    const result = await recoverStagedProjectExtensionUpdate(spaceId, botId, id, session).catch((cause: unknown) => { throw cause instanceof Error && /No staged update/.test(cause.message) ? new Error(st("content.bot.noUpdate")) : cause; });
    if (!result.installed) throw new Error(result.message ?? st("content.bot.updateFailed"));
    await reload();
  }, st("content.bot.updateFinished"));
  return <>
    <Drafts spaceId={spaceId} session={session} botId={botId} onAdded={reload} installed={data.list.map((item) => item.other?.instance.extension_id ?? "")} />
    {data.list.length === 0 && <span className="n-grey">{st("content.bot.none")}</span>}
    {data.list.map(({ id, name, other, full, apps }) => { const status = other?.instance.status, wants = full?.manifest.resourceRequirements ?? [], version = other?.manifest.bundle?.version, distrusted = other?.instance.publisher_trusted === false; return (
      <Later key={id} title={name}>
        {other && data.manage && <>
          <Row title={setupWords(other.instance.status, wants)} sub={version && st("content.versionLower", { version })}>
            {status === "staging" ? <Button size="small" tone="line" busy={busy === id} onClick={() => void finish(id)}>{st("content.bot.finish")}</Button>
              : <Switch label={st("content.isOn", { name })} on={status === "active"} disabled={Boolean(busy) || (distrusted && status !== "active")} onChange={(on) => void act(id, async () => { await setProjectExtensionEnabled(spaceId, botId, id, session, on); await reload(); }, on ? st("content.isOn", { name }) : st("content.isPaused", { name }))} />}
            <Menu label={st("content.moreFor", { name })} items={[{ label: st("content.remove"), icon: "trash", bad: true, onSelect: () => confirm({ title: st("content.removeNamed", { name }), text: st("content.bot.removeText"), yes: st("content.remove"), red: true, run: async () => { await removeChannelExtension(spaceId, botId, id, session); await reload(); say(t("t.isRemoved", { name })); } }) }]} />
          </Row>
          {status === "staging" && <p className="n-small n-grey">{st("content.bot.interrupted")}</p>}
          {distrusted && <Note tone="warn">{st("content.bot.distrusted")}</Note>}
          {problem && <Note tone="bad">{problem}</Note>}
        </>}
        {data.manage && full?.manifest.capabilityRequirements?.includes("extension.public.form") && <PublicForms spaceId={spaceId} session={session} botId={botId} installId={id} />}
        {data.manage && full?.manifest.capabilityRequirements?.includes("extension.apps.change") && <ExtensionChanges spaceId={spaceId} session={session} botId={botId} installId={id} />}
        {data.manage && full?.manifest.capabilityRequirements?.includes("extension.member.site") && <MemberSite spaceId={spaceId} session={session} botId={botId} installId={id} />}
        {data.manage && sharesData(full) && <Sharing spaceId={spaceId} session={session} botId={botId} installId={id} name={name} />}
        {data.manage && hasReviewableProjectExtensionResources(wants) && <AddonAccess spaceId={spaceId} session={session} botId={botId} installId={id} name={name} requirements={wants} />}
        <Suggesters spaceId={spaceId} session={session} botId={botId} installId={id} />
        {apps.map((app) => <Room key={app.appId} spaceId={spaceId} session={session} botId={botId} installId={id} {...app} />)}
        {other && data.manage && version && status !== "staging" && <Versions where={{ spaceId, session, projectId: botId }} onChange={reload} item={{ instance_id: id, extension_id: other.instance.extension_id, version, release_version: other.instance.release_version ?? null, generation: other.instance.generation, manifest_sha256: other.instance.manifest_sha256, permissions: other.manifest.declaredPermissions ?? [], capabilities: other.manifest.capabilityRequirements ?? [] }} />}
      </Later>); })}
    {data.manage && <More title={st("content.bot.ownComputer")}><Computers spaceId={spaceId} session={session} botId={botId} installed={data.rest} onAdded={reload} /></More>}
  </>;
}

/** Whether an add-on reads another's tables or puts pages on its members' site, so it has something to switch off. */
const sharesData = (item: ContainerInstallation | undefined) => item?.instance.status === "active" && (item.manifest.capabilityRequirements?.includes("extension.member.pages")
  || item.manifest.bundle?.primitives?.some((part) => "gadgetReads" in part && (part.gadgetReads as Array<{ from?: string }> | undefined)?.some((grant) => grant.from)));

/** Add-ons a bot wrote that wait for a person: what each will be able to do, then one tap to add it. */
function Drafts({ spaceId, session, botId, onAdded, installed }: Where & { onAdded: () => Promise<void>; installed: string[] }) {
  const { say } = useFeedback();
  const { busy, error, act } = useAct();
  // Only owners and admins may see drafts, and a host may not offer them at all: either way there is nothing to show.
  const { data, reload } = useLoad(() => listExtensionDrafts(spaceId, botId, session).catch(() => ({ drafts: [] as ExtensionDraft[], built_in: [] as string[] })), [spaceId, session, botId]);
  const [picked, setPicked] = React.useState<Record<string, Record<string, string>>>({});
  // Naelao's own add-ons wait to be asked for, and are not offered twice.
  const offer = data?.built_in?.includes("course-business") && !installed.includes("ext_store") && !data.drafts.some((draft) => draft.extension_id === "ext_store");
  const courses = offer && <Row title={st("content.courses.add")} sub={st("content.courses.addSub")}>
    <Button size="small" tone="line" busy={busy === "courses"} disabled={Boolean(busy)} onClick={() => void act("courses", async () => { await draftBuiltInExtension(spaceId, botId, "course-business", session); await reload(); })}>{st("content.add")}</Button>
  </Row>;
  if (!data?.drafts.length) return courses ? <>{courses}{error && <Note tone="bad">{error}</Note>}</> : null;
  return <Rows label={st("content.draft.title")}>
    <p className="n-small n-grey">{st("content.draft.sub")}</p>
    {data.drafts.map((draft) => <Later key={draft.draft_id} title={niceName(draft.extension_id)}>
      <span className="n-small">{st("content.draft.can")}</span>
      <ul className="n-small">{draft.access.map((line) => { const words = draftAccessWords(line); return words ? <li key={line.kind}>{words}</li> : null; })}</ul>
      {draft.apps?.map((entry) => entry.options.length ? <Field key={entry.id} label={st("content.draft.pick", { app: niceName(entry.app) })} hint={entry.purpose}>
        <Select value={picked[draft.draft_id]?.[entry.id] ?? ""} onChange={(event) => setPicked({ ...picked, [draft.draft_id]: { ...picked[draft.draft_id], [entry.id]: event.target.value } })}>
          <option value="">{st("content.draft.choose")}</option>
          {entry.options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select></Field> : entry.required && <Note key={entry.id}>{st("content.draft.noAccount", { app: niceName(entry.app) })}</Note>)}
      {error && <Note tone="bad">{error}</Note>}
      <Button size="small" busy={busy === draft.draft_id} disabled={Boolean(busy) || draft.apps?.some((entry) => entry.required && !picked[draft.draft_id]?.[entry.id])} onClick={() => void act(draft.draft_id, async () => {
        await installExtensionDraft(spaceId, botId, draft, session, Object.fromEntries(Object.entries(picked[draft.draft_id] ?? {}).filter(([, id]) => id))); await reload(); await onAdded(); say(st("content.draft.added", { name: niceName(draft.extension_id) }));
      })}>{st("content.add")}</Button>
      <Button size="small" tone="line" disabled={Boolean(busy)} onClick={() => void act(draft.draft_id, async () => { await discardExtensionDraft(spaceId, botId, draft.draft_id, session); await reload(); })}>{st("content.draft.discard")}</Button>
    </Later>)}
  </Rows>;
}

/** Ready-made computers this bot can run programs on. The plan is checked again when one is added. */
function Computers({ spaceId, session, botId, installed, onAdded }: Where & { installed: ContainerInstallation[]; onAdded: () => Promise<void> }) {
  const { confirm, say } = useFeedback();
  const { data, error, reload } = useLoad(() => listRuntimeCatalogue(spaceId, session, botId), [spaceId, session, botId]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const choices = runtimeChoices(data.images, new Set(installed.filter((item) => item.instance.status === "active").map((item) => item.instance.extension_id)));
  const used = installed.reduce((sum, item) => sum + (item.manifest.containers?.length ?? 0), 0), limit = data.installed_slots_per_workspace;
  const add = (item: RuntimeChoice) => confirm({ title: st("content.computer.addTitle", { name: item.name }), text: st("content.computer.addText", { size: item.size }), yes: st("content.addIt"), run: async () => {
    const result = await installRuntime(spaceId, session, item.id, { scope: "PROJECT_SHARED", projectId: botId });
    if (result.status === "promotion_confirmation_required") throw new Error(st("content.computer.otherSetup"));
    await onAdded(); say(t("t.isAdded", { name: item.name }));
  } });
  if (!choices.length) return <span className="n-grey">{st("content.computer.noneHere")}</span>;
  return <>
    <Rows>{choices.map((item) => <Row key={item.id} title={item.name} sub={item.state === "plan" ? st("content.computer.notInPlan") : [item.about, item.size].filter(Boolean).join(" ")}>
      {item.state === "added" ? <Pill tone="green">{st("content.computer.added")}</Pill> : item.state === "ready" && <Button size="small" tone="line" disabled={used >= limit} onClick={() => add(item)}>{st("content.add")}</Button>}</Row>)}</Rows>
    <span className="n-small n-grey">{st("content.computer.inUse", { used, limit })}</span>
  </>;
}

/** What a draft asks for, in words a person can read rather than tool ids and cron. Empty when another line says it. */
function draftAccessWords(line: ExtensionDraft["access"][number]): string {
  const after = (value: string) => value.slice(value.indexOf(": ") + 2);
  if (line.kind === "timer") return st("content.draft.timer", { list: `${line.values.map((value) => whenWords(after(value))).join(", ")} (UTC)` });
  if (line.kind === "apps") return st("content.draft.apps", { list: line.values.map((value) => {
    const app = value.slice(0, value.indexOf(": ")), prefix = new RegExp(`^${app.replace(/[^a-z0-9]/gi, "")}_`, "i");
    return `${niceName(app)} (${after(value).split(", ").map((action) => action.replace(prefix, "").replace(/[_.]/g, " ").toLowerCase()).join(", ")})`;
  }).join(", ") });
  if (line.kind === "workflow_tools") {
    // Its own tables and the picked apps have their own lines.
    const words = line.values.flatMap((tool) => tool.startsWith("extension.") ? [] : tool === "notify.owner" ? [st("content.draft.tool.notify")]
      : tool === "search" ? [st("content.draft.tool.search")] : tool.startsWith("document.") ? [st("content.draft.tool.documents")] : [tool]);
    return words.length ? st("content.draft.workflow_tools", { list: [...new Set(words)].join(", ") }) : "";
  }
  return st(`content.draft.${line.kind}`, { list: line.values.join(", ") });
}

/** Helpers that may write a settings draft. An owner still turns it on. */
function Suggesters({ spaceId, session, botId, installId }: Where & { installId: string }) {
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(() => getProjectExtensionAgentMaintenance(spaceId, botId, installId, session), [spaceId, session, botId, installId]);
  if (!data) return failed ? <Failed onRetry={() => void reload()}>{failed}</Failed> : <Loading rows={1} />;
  const gone = data.grants.filter((grant) => !data.eligible_agents.some((agent) => agent.id === grant.agent_id)).map((grant) => ({ id: grant.agent_id, name: st("content.helper.left") }));
  const people = [...data.eligible_agents, ...gone];
  if (!people.length) return <span className="n-small n-grey">{st("content.helper.none")}</span>;
  return <>
    <Rows label={st("content.helper.label")}>{people.map((agent) => { const grant = data.grants.find((item) => item.agent_id === agent.id); return (
      <Row key={agent.id} title={agent.name}><Switch label={st("content.helper.may", { name: agent.name })} on={Boolean(grant)} disabled={Boolean(busy)} onChange={(on) => void act(agent.id, async () => {
        await (on ? grantProjectExtensionAgentMaintenance : revokeProjectExtensionAgentMaintenance)(spaceId, botId, installId, session, { agentId: agent.id, expectedRevision: grant?.revision ?? 0 });
        await reload();
      }, on ? st("content.helper.may", { name: agent.name }) : st("content.helper.cant", { name: agent.name }))} /></Row>); })}</Rows>
    {error && <Note tone="bad">{error}</Note>}
  </>;
}

function Room({ spaceId, session, botId, installId, appId, name }: Where & { installId: string; appId: string; name: string }) {
  const { data } = useLoad(async () => readStorage(await callProjectExtensionStorageUsage(spaceId, botId, appId, installId, session), appId), [spaceId, session, botId, appId, installId]);
  return data ? <><span className="n-small">{st(data.fades ? "content.room.usesFades" : "content.room.uses", { name, kept: data.kept })}</span><Bar thin value={data.percent} label={st("content.room.bar", { name })} /></> : null;
}
