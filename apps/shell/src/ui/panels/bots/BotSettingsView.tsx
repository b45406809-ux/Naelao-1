"use client";

// One bot's settings: its job, how much it does alone, who can reach it, and pausing, copying, giving away or deleting it.

import { t as st } from "@/lib/i18n/screens/bots";
import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import {
  ApiError, createBotProject, deleteBot, getAssistantCapabilities, getBotMentionPolicy, getProject, getProjectUsageSummary, listAgentDefinitions, listBotOwnershipTransfers, listProjects, listSpaceMembers,
  requestBotOwnershipTransfer, actOnBotOwnershipTransfer, setBotMentionPolicy, setBotPaused, setProjectAvatar, updateProject, type BotMentionPolicy, type Project,
} from "@/lib/api";
import { notifyBotListChanged } from "@/lib/bot-list-events";
import { BotTile } from "../../avatar";
import { Bar, Button, Failed, Field, IconButton, Input, Loading, More, Note, Row, Rows, Segment, Select, Switch, TextArea, plainError, useFeedback, useLoad } from "../../kit";
import { useSession } from "../../shell/SessionContext";
import { useShell } from "../../shell/ShellData";
import { AgentRules } from "./AgentRules";
import { BotModel } from "./BotModel";
import { Departments, Decisions, SharedFacts } from "./BotExtras";
import { TOOL_LEVELS, payerLabel, usageLabel } from "./logic";
import { AvatarPicker, NumberRow, Rehearse, useAct, useRights, type Scope } from "./parts";

const PLANNER = "naelao-agent";
type Tab = "job" | "limits" | "reach" | "more";
const TABS: ReadonlyArray<{ value: Tab; label: string }> = [{ value: "job", get label() { return st("bots.job"); } }, { value: "limits", get label() { return st("bots.limits"); } }, { value: "reach", get label() { return st("bots.reach"); } }, { value: "more", get label() { return st("bots.more"); } }];
type Patch = Parameters<typeof updateProject>[3];
type TabProps = Scope & { bot: Project; edit: boolean; save: (patch: Patch, done?: string) => Promise<boolean>; merge: (patch: Partial<Project>) => void };

export function BotSettingsView({ spaceId, session, bot: listed, small, onBack }: Scope & { bot: Project; small?: boolean; onBack?: () => void }) {
  const [tab, setTab] = React.useState<Tab>("job");
  const { data: bot, error, reload, setData } = useLoad(() => getProject(spaceId, listed.id, session), [spaceId, listed.id]);
  const rights = useRights(bot ?? listed);
  const { error: failed, act } = useAct();
  const { say } = useFeedback();
  const now = bot ?? listed;
  const merge = (patch: Partial<Project>) => { setData((before) => before ? { ...before, ...patch } : before); notifyBotListChanged({ spaceId, viewerId: session.endUserId }); };
  const save = (patch: Patch, done = st("bots.saved")) => {
    const back = Object.fromEntries(Object.keys(patch).map((key) => [key, now[key as keyof Project] ?? null])) as Patch;
    const send = async (next: Patch) => { await updateProject(spaceId, now.id, session, next); merge(next as Partial<Project>); };
    return act("save", () => send(patch), done, () => void send(back).catch(() => say(t("t.undoFailed"))));
  };
  const tabProps: TabProps = { spaceId, session, bot: now, edit: rights.edit, save, merge };
  return (
    <div className="n-stack">
      <div className="n-head">
        {onBack && <IconButton icon="back" label={st("bots.allBots")} onClick={onBack} />}
        <BotTile id={now.id} name={now.name} avatarKey={now.avatar_key} size={small ? 28 : 44} />
        <span style={{ minWidth: 0, flex: "1 1 120px" }}><h2>{now.name}</h2>{now.description && <span className="n-small n-grey" style={{ display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{now.description}</span>}</span>
        {!small && <Segment label={st("bots.p.botset")} value={tab} options={TABS} onChange={setTab} />}
      </div>
      {Boolean(now.bot_paused) && <Note tone="warn">{st("bots.botPaused", { name: now.name })}</Note>}
      {failed && <Note tone="bad">{failed}</Note>}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !bot ? <Loading /> : small ? <Rows>
        <Row title={st("bots.creditsDay")} sub={bot.daily_spend_cap_credits ? st("bots.upTo", { count: bot.daily_spend_cap_credits.toLocaleString(dateLocale()) }) : st("bots.noLimit")} />
        <Row title={st("bots.msgsPerson")} sub={bot.external_daily_message_cap ? st("bots.atMostDay", { count: bot.external_daily_message_cap }) : st("bots.noLimit")} />
        {bot.viewer_can_pause && <PauseRow {...tabProps} />}
      </Rows> : <>
        {!rights.edit && <Note>{st("bots.onlyOwner")}</Note>}
        {tab === "job" ? <Job {...tabProps} /> : tab === "limits" ? <Limits {...tabProps} /> : tab === "reach" ? <Reach {...tabProps} mine={rights.mine} /> : <Rest {...tabProps} mine={rights.mine} onGone={onBack} />}
      </>}
    </div>
  );
}

function Job({ spaceId, session, bot, edit, save, merge }: TabProps) {
  const { draft, openPanel } = useSession();
  const [name, setName] = React.useState(bot.name);
  const [job, setJob] = React.useState(bot.description ?? "");
  const [saving, setSaving] = React.useState(false);
  const { data: agents } = useLoad(() => listAgentDefinitions(spaceId, session), [spaceId]);
  React.useEffect(() => { setName(bot.name); setJob(bot.description ?? ""); }, [bot.name, bot.description]);
  const changed = name.trim() !== bot.name || job.trim() !== (bot.description ?? "").trim();
  const others = (agents ?? []).filter((agent) => agent.id !== PLANNER);
  return (
    <div className="n-stack">
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (!changed || !name.trim()) return; setSaving(true); void save({ name: name.trim(), description: job.trim() }).finally(() => setSaving(false)); }}>
        <Field label={st("bots.name")}><Input value={name} maxLength={120} disabled={!edit} onChange={(event) => setName(event.target.value)} /></Field>
        <Field label={st("bots.job")} hint={st("bots.jobHint", { name: bot.name })}><TextArea rows={3} value={job} maxLength={2000} disabled={!edit} placeholder={st("bots.jobPh")} onChange={(event) => setJob(event.target.value)} style={{ padding: "10px 14px", lineHeight: 1.5 }} /></Field>
        {edit && <span className="n-line"><Button type="submit" tone="dark" busy={saving} disabled={!changed || !name.trim()}>{st("bots.save")}</Button><Button onClick={() => draft(`Change ${bot.name}'s job so that `)}>{st("bots.sayChat")}</Button></span>}
      </form>
      <Rows><Row title={st("bots.p.instructions")} sub={st("bots.p.instructions.b")}><Button tone="line" onClick={() => openPanel("instructions")}>{st("bots.open")}</Button></Row></Rows>
      <BotModel spaceId={spaceId} session={session} bot={bot} />
      {bot.viewer_can_change_avatar && <Picture spaceId={spaceId} session={session} bot={bot} merge={merge} />}
      <div>
        <More title={st("bots.tryOut", { name: bot.name })}><Rehearse spaceId={spaceId} session={session} name={bot.name} projectId={bot.id} /></More>
        <More title={st("bots.whoAnswers")}>
          <Field label={st("bots.chatsBy", { name: bot.name })} hint={st("bots.chatsBy.hint")}>
            <Select value={bot.default_agent_id ?? ""} disabled={!edit} onChange={(event) => void save({ default_agent_id: event.target.value || PLANNER })}>
              <option value={PLANNER}>{st("bots.itself", { name: bot.name })}</option>
              {!bot.default_agent_id && <option value="">{st("bots.notChosen")}</option>}
              {others.map((agent) => <option key={agent.id} value={agent.id}>{agent.name ?? st("bots.unnamedHelper")}</option>)}
            </Select>
          </Field>
          {bot.allowed_agent_ids && <p className="n-lead">{st("bots.handTo", { names: others.filter((agent) => bot.allowed_agent_ids?.includes(agent.id)).map((agent) => agent.name ?? st("bots.aHelper")).join(", ") || st("bots.nobody") })}</p>}
        </More>
      </div>
    </div>
  );
}

/** Shows a pick right away and saves the last one, so arrow keys can run through the pictures. */
function Picture({ spaceId, session, bot, merge }: Pick<TabProps, "spaceId" | "session" | "bot" | "merge">) {
  const { say } = useFeedback();
  const [picked, setPicked] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const wanted = React.useRef<string | null>(null), saving = React.useRef(false);
  const pick = async (key: string) => {
    wanted.current = key; setPicked(key); setError("");
    if (saving.current) return;
    saving.current = true;
    try {
      let saved = "";
      while (wanted.current !== saved) { saved = wanted.current; merge({ avatar_key: (await setProjectAvatar(spaceId, bot.id, saved, session)).avatar_key }); }
      say(t("t.pictureSaved"));
    } catch (cause) { setPicked(null); setError(plainError(cause)); } finally { saving.current = false; }
  };
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      <span className="n-label" style={{ margin: 0 }}>{st("bots.picture")}</span>
      <AvatarPicker id={bot.id} name={bot.name} value={picked ?? bot.avatar_key} onPick={(key) => void pick(key)} />
      {error && <Note tone="bad">{st("bots.pictureSaved2", { error })}</Note>}
    </div>
  );
}

function Limits({ spaceId, session, bot, edit, save }: TabProps) {
  const { bots, spaceBot } = useShell();
  const [days, setDays] = React.useState(30);
  const { data: usage, error } = useLoad(() => getProjectUsageSummary(spaceId, bot.id, session, days), [spaceId, bot.id, days]);
  const cap = bot.daily_spend_cap_credits ?? 0;
  const perDay = usage ? usage.cost_credits / Math.max(1, usage.days) : 0;
  const agentId = bot.default_agent_id;
  const shared = [...bots, ...(spaceBot ? [spaceBot] : [])].filter((one) => one.id !== bot.id && one.default_agent_id === agentId).length;
  return (
    <div className="n-stack">
      {agentId ? <AgentRules spaceId={spaceId} session={session} agentId={agentId} name={bot.name} edit={edit} shared={shared} /> : <Note>{st("bots.asksAll", { name: bot.name })}</Note>}
      <Rows>
        <NumberRow title={st("bots.creditsDay")} unit={st("bots.unit.credits")} sub={usage && cap ? st("bots.usesAbout", { count: Math.round(perDay).toLocaleString(dateLocale()) }) : st("bots.stopsAt")} value={cap} disabled={!edit} onSave={(next) => void save({ daily_spend_cap_credits: next })} />
        <NumberRow title={st("bots.msgsPerson")} unit={st("bots.unit.aDay")} sub={st("bots.atMostOutside")} value={bot.external_daily_message_cap ?? 0} max={10_000} disabled={!edit} onSave={(next) => void save({ external_daily_message_cap: next })} />
      </Rows>
      {perDay > 0 && cap > 0 && <Bar value={(perDay / cap) * 100} label={st("bots.avgUse")} />}
      <div>
        <More title={st("bots.whatUsed")}>
          <Segment label={st("bots.period")} value={String(days)} options={[{ value: "1", label: st("bots.day1") }, { value: "7", label: st("bots.week1") }, { value: "30", label: st("bots.d30") }, { value: "90", label: st("bots.d90") }]} onChange={(next) => setDays(Number(next))} />
          {error ? <p className="n-lead">{st("bots.usedAdmins")}</p> : !usage ? <Loading rows={2} /> : usage.event_count === 0 ? <p className="n-lead">{st("bots.usedNone")}</p> : <Rows>
            <Row title={st("bots.total")}><strong>{st("bots.nCredits", { count: usage.cost_credits.toLocaleString(dateLocale()) })}</strong></Row>
            {usage.breakdown.map((item, index) => <Row key={index} title={usageLabel(item.event_type)} sub={[item.provider ?? item.connector_provider, `${item.quantity.toLocaleString(dateLocale())} ${item.unit}`, payerLabel(item.payer_kind)].filter(Boolean).join(" · ")}><span className="n-small">{item.unpriced_event_count > 0 ? st("bots.notCharged") : st("bots.nCredits", { count: (item.cost_credits ?? 0).toLocaleString(dateLocale()) })}</span></Row>)}
          </Rows>}
        </More>
        <More title={st("bots.moreLimits")}><Rows>
          <NumberRow title={st("bots.openSessions")} unit={st("bots.unit.sessions")} sub={st("bots.openSessions.b")} value={bot.max_threads ?? 0} disabled={!edit} onSave={(next) => void save({ max_threads: next })} />
          <Row title={st("bots.runOn")} sub={st("bots.runOn.b")}>
            <Select aria-label={st("bots.runOn")} value={bot.execution_ceiling ?? 5} disabled={!edit} style={{ width: "auto", maxWidth: 220 }} onChange={(event) => void save({ execution_ceiling: Number(event.target.value) })}>
              {TOOL_LEVELS.map((level, index) => <option key={level} value={index + 1}>{level}</option>)}
            </Select>
          </Row>
        </Rows></More>
      </div>
    </div>
  );
}

const MENTION: ReadonlyArray<{ value: BotMentionPolicy; label: string }> = [{ value: "anyone", get label() { return st("bots.m.anyone"); } }, { value: "group_members", get label() { return st("bots.m.approved"); } }, { value: "nobody", get label() { return st("bots.m.nobody"); } }];

function Reach({ spaceId, session, bot, mine, save }: TabProps & { mine: boolean }) {
  const { projects, go } = useShell();
  const { openPanel } = useSession();
  const { say } = useFeedback();
  const { busy, error, act } = useAct();
  const { data: policy, error: unread, reload, setData } = useLoad(async () => mine ? await getBotMentionPolicy(spaceId, bot.id, session) : null, [spaceId, bot.id, mine]);
  const { data: can } = useLoad(() => getAssistantCapabilities(spaceId, session, bot.id), [spaceId, bot.id]);
  const joined = projects.filter((project) => project.bot_ids?.includes(bot.id));
  const setPolicy = (next: BotMentionPolicy) => void act("policy", async () => setData(await setBotMentionPolicy(spaceId, bot.id, next, session)), st("bots.saved"), policy ? () => void setBotMentionPolicy(spaceId, bot.id, policy, session).then(setData, () => say(t("t.undoFailed"))) : undefined);
  return (
    <div className="n-stack">
      <Rows>
        {mine ? <Row title={st("bots.whoAsk", { name: bot.name })} sub={unread ? st("bots.whoAsk.fail") : undefined}>
          {unread ? <Button size="small" tone="line" onClick={() => void reload()}>{st("bots.tryAgain")}</Button> : <Select aria-label={st("bots.whoAsk", { name: bot.name })} value={policy ?? "group_members"} disabled={!policy || Boolean(busy)} style={{ width: "auto" }} onChange={(event) => setPolicy(event.target.value as BotMentionPolicy)}>{MENTION.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select>}
        </Row> : <Row title={st("bots.whoAsk", { name: bot.name })} sub={st("bots.ownerChange")} />}
        {mine && <Row title={st("bots.presence", { name: bot.name })} sub={st("bots.presence.b")}><Switch label={st("bots.presence", { name: bot.name })} on={Boolean(bot.allow_session_presence)} onChange={(on) => void save({ allow_session_presence: on })} /></Row>}
        <Row title={st("bots.channelsT")} sub={st("bots.channelsT.b")}><Button tone="line" onClick={() => openPanel("channels")}>{st("bots.open")}</Button></Row>
        <Row title={st("bots.appsT")} sub={st("bots.appsT.b")}><Button tone="line" onClick={() => openPanel("apps")}>{st("bots.open")}</Button></Row>
        <Row title={st("bots.schedT")} sub={st("bots.schedT.b")}><Button tone="line" onClick={() => openPanel("sched")}>{st("bots.open")}</Button></Row>
        <Row title={st("bots.computersT")} sub={st("bots.computersT.b")}><Button tone="line" onClick={() => go("computers")}>{st("bots.open")}</Button></Row>
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
      {joined.length > 0 && <Rows label={st("bots.worksIn")}>{joined.map((project) => <Row key={project.id} title={project.title} onOpen={() => go(`shared-projects/${project.id}`)} />)}</Rows>}
      {can && can.prebuilts.length > 0 && <More title={st("bots.builtIn", { count: can.prebuilt_count })}><Rows>{can.prebuilts.map((item) => <Row key={item.name} title={item.name.replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase())} sub={item.description} />)}</Rows></More>}
    </div>
  );
}

function PauseRow({ spaceId, session, bot, merge }: TabProps) {
  const { busy, error, act } = useAct();
  const set = async (paused: boolean) => { const next = await setBotPaused(spaceId, bot.id, paused, session); merge({ bot_paused: next.bot_paused, bot_paused_at: next.bot_paused_at, bot_paused_by: next.bot_paused_by }); };
  return <Row title={st("bots.pauseX", { name: bot.name })} sub={error || st("bots.pause.b")}><Switch label={st("bots.pauseX", { name: bot.name })} on={Boolean(bot.bot_paused)} disabled={Boolean(busy)} onChange={(on) => void act("pause", () => set(on), on ? st("bots.paused") : st("bots.workingAgain"), () => void set(!on))} /></Row>;
}

function Rest(props: TabProps & { mine: boolean; onGone?: (() => void) | undefined }) {
  const { spaceId, session, bot, edit, mine, save, onGone } = props;
  const { go } = useShell();
  const { confirm } = useFeedback();
  const { openPanel } = useSession();
  const { busy, error, act } = useAct();
  const [away, setAway] = React.useState(bot.away_message ?? "");
  const copy = () => void act("copy", async () => {
    const made = await createBotProject(spaceId, session, await freeName(), bot.description);
    await updateProject(spaceId, made.id, session, {
      daily_spend_cap_credits: bot.daily_spend_cap_credits ?? 0, external_daily_message_cap: bot.external_daily_message_cap ?? 0, max_threads: bot.max_threads, execution_ceiling: bot.execution_ceiling ?? 5,
      ...(bot.default_agent_id ? { default_agent_id: bot.default_agent_id } : {}), ...(bot.away_message ? { away_message: bot.away_message } : {}),
    }).catch(() => { throw new Error(st("bots.limitsNotCopied", { name: made.name })); });
    go(`bots/${made.id}`);
  }, st("bots.copied"));
  const freeName = async () => {
    const taken = new Set((await listProjects(spaceId, session)).map((one) => one.name.toLowerCase()));
    for (let count = 1; ; count++) { const name = `${bot.name} copy${count > 1 ? ` ${count}` : ""}`; if (!taken.has(name.toLowerCase())) return name; }
  };
  return (
    <div className="n-stack">
      <Rows>
        {bot.viewer_can_pause && <PauseRow {...props} />}
        {edit && <Row title={st("bots.away")} sub={st("bots.away.b")}><Input aria-label={st("bots.away")} value={away} maxLength={500} placeholder={st("bots.away.ph")} style={{ width: 240, maxWidth: "100%" }} onChange={(event) => setAway(event.target.value)} onBlur={() => { if (away.trim() !== (bot.away_message ?? "")) void save({ away_message: away.trim() || null }); }} /></Row>}
        {mine && <GiveAway spaceId={spaceId} session={session} bot={bot} />}
        <Row title={st("bots.makeCopy")} sub={st("bots.makeCopy.b")}><Button tone="line" busy={busy === "copy"} onClick={copy}>{st("bots.copy")}</Button></Row>
        <Row title={st("bots.memSkills")} sub={st("bots.memSkills.b", { name: bot.name })}><Button tone="line" onClick={() => openPanel("memory")}>{st("bots.memory")}</Button><Button tone="line" onClick={() => openPanel("skills")}>{st("bots.skills")}</Button></Row>
        {bot.viewer_can_pause && <Row title={st("bots.deleteX", { name: bot.name })} sub={st("bots.getBack", { name: bot.name })}><Button tone="line" onClick={() => confirm({
          title: st("bots.deleteQ", { name: bot.name }), red: true, yes: st("bots.deleteX", { name: bot.name }), no: st("bots.keepX", { name: bot.name }), typeToConfirm: bot.name.trim(),
          text: st("bots.deleteText", { name: bot.name }),
          run: async () => { await deleteBot(spaceId, bot.id, bot.name.trim(), session); notifyBotListChanged({ spaceId, viewerId: session.endUserId }); if (onGone) onGone(); else go("bots"); },
        })}>{st("bots.delete")}</Button></Row>}
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
      <div>
        <More title={st("bots.decisions")}><Decisions spaceId={spaceId} session={session} botId={bot.id} /></More>
        <More title={st("bots.facts")}><SharedFacts spaceId={spaceId} session={session} botId={bot.id} /></More>
        <More title={st("bots.departments")}><Departments spaceId={spaceId} session={session} botId={bot.id} /></More>
      </div>
    </div>
  );
}

function GiveAway({ spaceId, session, bot }: Scope & { bot: Project }) {
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const [to, setTo] = React.useState("");
  const { data, reload } = useLoad(async () => {
    const [members, offers] = await Promise.all([listSpaceMembers(spaceId, session), listBotOwnershipTransfers(spaceId, session)]);
    return { members: members.filter((one) => one.status === "active" && one.end_user_id !== session.endUserId), offer: offers.find((one) => one.project_id === bot.id && one.direction === "outgoing") };
  }, [spaceId, bot.id]);
  const nameOf = (id: string) => { const one = data?.members.find((member) => member.end_user_id === id); return one?.display_name?.trim() || one?.email || st("bots.aMember"); };
  if (!data) return null;
  if (data.offer) return <Row title={st("bots.offeredTo", { name: bot.name, person: nameOf(data.offer.to_user_id) })} sub={error || st("bots.haveAccept")}><Button tone="line" busy={Boolean(busy)} onClick={() => void act("cancel", async () => { await actOnBotOwnershipTransfer(spaceId, data.offer!.id, "cancel", session); await reload(); }, st("bots.offerBack"))}>{st("bots.takeBack")}</Button></Row>;
  if (data.members.length === 0) return <Row title={st("bots.giveTo", { name: bot.name })} sub={st("bots.inviteFirst")} />;
  return (
    <Row title={st("bots.giveTo", { name: bot.name })} sub={st("bots.giveTo.b")}>
      <Select aria-label={st("bots.newOwner")} value={to} style={{ width: "auto", maxWidth: 180 }} onChange={(event) => setTo(event.target.value)}><option value="">{st("bots.choosePerson")}</option>{data.members.map((one) => <option key={one.end_user_id} value={one.end_user_id}>{nameOf(one.end_user_id)}</option>)}</Select>
      <Button tone="line" disabled={!to} onClick={() => confirm({
        title: st("bots.offerQ", { name: bot.name, person: nameOf(to) }), yes: st("bots.sendOffer"), text: st("bots.offer.text"),
        run: async () => {
          try { await requestBotOwnershipTransfer(spaceId, bot.id, to, session); } catch (cause) {
            if (cause instanceof ApiError && `${cause.errorCode} ${cause.message}`.includes("legacy_project_membership")) throw new Error(st("bots.oldSharing", { name: bot.name }));
            throw cause;
          }
          say(t("t.offerSent")); setTo(""); await reload();
        },
      })}>{st("bots.offer")}</Button>
    </Row>
  );
}
