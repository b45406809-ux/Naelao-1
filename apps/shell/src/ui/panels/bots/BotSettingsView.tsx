"use client";

// One bot's settings: its job, how much it does alone, who can reach it, and pausing, copying, giving away or deleting it.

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
const TABS: ReadonlyArray<{ value: Tab; label: string }> = [{ value: "job", label: "Job" }, { value: "limits", label: "Limits" }, { value: "reach", label: "Reach" }, { value: "more", label: "More" }];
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
  const save = (patch: Patch, done = "Saved") => {
    const back = Object.fromEntries(Object.keys(patch).map((key) => [key, now[key as keyof Project] ?? null])) as Patch;
    const send = async (next: Patch) => { await updateProject(spaceId, now.id, session, next); merge(next as Partial<Project>); };
    return act("save", () => send(patch), done, () => void send(back).catch(() => say(t("t.undoFailed"))));
  };
  const tabProps: TabProps = { spaceId, session, bot: now, edit: rights.edit, save, merge };
  return (
    <div className="n-stack">
      <div className="n-head">
        {onBack && <IconButton icon="back" label="All bots" onClick={onBack} />}
        <BotTile id={now.id} name={now.name} avatarKey={now.avatar_key} size={small ? 28 : 44} />
        <span style={{ minWidth: 0, flex: "1 1 120px" }}><h2>{now.name}</h2>{now.description && <span className="n-small n-grey" style={{ display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{now.description}</span>}</span>
        {!small && <Segment label="Bot settings" value={tab} options={TABS} onChange={setTab} />}
      </div>
      {Boolean(now.bot_paused) && <Note tone="warn">{now.name} is paused. New chats and scheduled work wait.</Note>}
      {failed && <Note tone="bad">{failed}</Note>}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !bot ? <Loading /> : small ? <Rows>
        <Row title="Credits a day" sub={bot.daily_spend_cap_credits ? `Up to ${bot.daily_spend_cap_credits.toLocaleString(dateLocale())}` : "No limit"} />
        <Row title="Messages to one person" sub={bot.external_daily_message_cap ? `At most ${bot.external_daily_message_cap} a day` : "No limit"} />
        {bot.viewer_can_pause && <PauseRow {...tabProps} />}
      </Rows> : <>
        {!rights.edit && <Note>Only the bot&apos;s owner or a Space admin can change these.</Note>}
        {tab === "job" ? <Job {...tabProps} /> : tab === "limits" ? <Limits {...tabProps} /> : tab === "reach" ? <Reach {...tabProps} mine={rights.mine} /> : <Rest {...tabProps} mine={rights.mine} onGone={onBack} />}
      </>}
    </div>
  );
}

function Job({ spaceId, session, bot, edit, save, merge }: TabProps) {
  const { draft } = useSession();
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
        <Field label="Name"><Input value={name} maxLength={120} disabled={!edit} onChange={(event) => setName(event.target.value)} /></Field>
        <Field label="Job" hint={`${bot.name} reads this before every chat.`}><TextArea rows={3} value={job} maxLength={2000} disabled={!edit} placeholder="What it does, for whom, and what it must never do" onChange={(event) => setJob(event.target.value)} style={{ padding: "10px 14px", lineHeight: 1.5 }} /></Field>
        {edit && <span className="n-line"><Button type="submit" tone="dark" busy={saving} disabled={!changed || !name.trim()}>Save</Button><Button onClick={() => draft(`Change ${bot.name}'s job so that `)}>Say it in the chat</Button></span>}
      </form>
      <BotModel spaceId={spaceId} session={session} bot={bot} />
      {bot.viewer_can_change_avatar && <Picture spaceId={spaceId} session={session} bot={bot} merge={merge} />}
      <div>
        <More title={`Try ${bot.name} out`}><Rehearse spaceId={spaceId} session={session} name={bot.name} projectId={bot.id} /></More>
        <More title="Who answers">
          <Field label={`Chats with ${bot.name} are answered by`} hint="A helper you made can answer in its place, with its own instructions and rules.">
            <Select value={bot.default_agent_id ?? ""} disabled={!edit} onChange={(event) => void save({ default_agent_id: event.target.value || PLANNER })}>
              <option value={PLANNER}>{bot.name} itself</option>
              {!bot.default_agent_id && <option value="">Not chosen yet</option>}
              {others.map((agent) => <option key={agent.id} value={agent.id}>{agent.name ?? "Unnamed helper"}</option>)}
            </Select>
          </Field>
          {bot.allowed_agent_ids && <p className="n-lead">May hand work to {others.filter((agent) => bot.allowed_agent_ids?.includes(agent.id)).map((agent) => agent.name ?? "a helper").join(", ") || "nobody"}.</p>}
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
      <span className="n-label" style={{ margin: 0 }}>Picture</span>
      <AvatarPicker id={bot.id} name={bot.name} value={picked ?? bot.avatar_key} onPick={(key) => void pick(key)} />
      {error && <Note tone="bad">The picture was not saved. {error}</Note>}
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
      {agentId ? <AgentRules spaceId={spaceId} session={session} agentId={agentId} name={bot.name} edit={edit} shared={shared} /> : <Note>{bot.name} asks before every step until you choose who answers, under Job.</Note>}
      <Rows>
        <NumberRow title="Credits a day" unit="credits" sub={usage && cap ? `Uses about ${Math.round(perDay).toLocaleString(dateLocale())} a day. At the limit it stops and tells you` : "At the limit it stops and tells you"} value={cap} disabled={!edit} onSave={(next) => void save({ daily_spend_cap_credits: next })} />
        <NumberRow title="Messages to one person" unit="a day" sub="At most this many a day, outside the Space" value={bot.external_daily_message_cap ?? 0} max={10_000} disabled={!edit} onSave={(next) => void save({ external_daily_message_cap: next })} />
      </Rows>
      {perDay > 0 && cap > 0 && <Bar value={(perDay / cap) * 100} label="Average use of the daily limit" />}
      <div>
        <More title="What it used">
          <Segment label="Period" value={String(days)} options={[{ value: "1", label: "Day" }, { value: "7", label: "Week" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]} onChange={(next) => setDays(Number(next))} />
          {error ? <p className="n-lead">Only the bot&apos;s admins can see what it used.</p> : !usage ? <Loading rows={2} /> : usage.event_count === 0 ? <p className="n-lead">Nothing used in this time.</p> : <Rows>
            <Row title="Total"><strong>{usage.cost_credits.toLocaleString(dateLocale())} credits</strong></Row>
            {usage.breakdown.map((item, index) => <Row key={index} title={usageLabel(item.event_type)} sub={[item.provider ?? item.connector_provider, `${item.quantity.toLocaleString(dateLocale())} ${item.unit}`, payerLabel(item.payer_kind)].filter(Boolean).join(" · ")}><span className="n-small">{item.unpriced_event_count > 0 ? "Not charged" : `${(item.cost_credits ?? 0).toLocaleString(dateLocale())} credits`}</span></Row>)}
          </Rows>}
        </More>
        <More title="More limits"><Rows>
          <NumberRow title="Open sessions" unit="sessions" sub="How many it may have at once" value={bot.max_threads ?? 0} disabled={!edit} onSave={(next) => void save({ max_threads: next })} />
          <Row title="What it may run on" sub="Each step includes the ones before it">
            <Select aria-label="What it may run on" value={bot.execution_ceiling ?? 5} disabled={!edit} style={{ width: "auto", maxWidth: 220 }} onChange={(event) => void save({ execution_ceiling: Number(event.target.value) })}>
              {TOOL_LEVELS.map((level, index) => <option key={level} value={index + 1}>{level}</option>)}
            </Select>
          </Row>
        </Rows></More>
      </div>
    </div>
  );
}

const MENTION: ReadonlyArray<{ value: BotMentionPolicy; label: string }> = [{ value: "anyone", label: "Anyone in the project" }, { value: "group_members", label: "People I approve" }, { value: "nobody", label: "Nobody" }];

function Reach({ spaceId, session, bot, mine, save }: TabProps & { mine: boolean }) {
  const { projects, go } = useShell();
  const { openPanel } = useSession();
  const { say } = useFeedback();
  const { busy, error, act } = useAct();
  const { data: policy, error: unread, reload, setData } = useLoad(async () => mine ? await getBotMentionPolicy(spaceId, bot.id, session) : null, [spaceId, bot.id, mine]);
  const { data: can } = useLoad(() => getAssistantCapabilities(spaceId, session, bot.id), [spaceId, bot.id]);
  const joined = projects.filter((project) => project.bot_ids?.includes(bot.id));
  const setPolicy = (next: BotMentionPolicy) => void act("policy", async () => setData(await setBotMentionPolicy(spaceId, bot.id, next, session)), "Saved", policy ? () => void setBotMentionPolicy(spaceId, bot.id, policy, session).then(setData, () => say(t("t.undoFailed"))) : undefined);
  return (
    <div className="n-stack">
      <Rows>
        {mine ? <Row title={`Who can ask ${bot.name} in a project`} sub={unread ? "We could not read this setting." : undefined}>
          {unread ? <Button size="small" tone="line" onClick={() => void reload()}>Try again</Button> : <Select aria-label={`Who can ask ${bot.name} in a project`} value={policy ?? "group_members"} disabled={!policy || Boolean(busy)} style={{ width: "auto" }} onChange={(event) => setPolicy(event.target.value as BotMentionPolicy)}>{MENTION.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select>}
        </Row> : <Row title={`Who can ask ${bot.name} in a project`} sub="Only its owner can change this" />}
        {mine && <Row title={`Others can see when ${bot.name} is working`} sub="Never what your private chats say"><Switch label={`Others can see when ${bot.name} is working`} on={Boolean(bot.allow_session_presence)} onChange={(on) => void save({ allow_session_presence: on })} /></Row>}
        <Row title="Channels" sub="Email, phone, WhatsApp, Telegram and website chat"><Button tone="line" onClick={() => openPanel("channels")}>Open</Button></Row>
        <Row title="Apps" sub="Accounts it may use"><Button tone="line" onClick={() => openPanel("apps")}>Open</Button></Row>
        <Row title="Schedules" sub="Work it does by itself"><Button tone="line" onClick={() => openPanel("sched")}>Open</Button></Row>
        <Row title="Computers" sub="Where it can click and run things"><Button tone="line" onClick={() => go("computers")}>Open</Button></Row>
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
      {joined.length > 0 && <Rows label="Works in these projects">{joined.map((project) => <Row key={project.id} title={project.title} onOpen={() => go(`shared-projects/${project.id}`)} />)}</Rows>}
      {can && can.prebuilts.length > 0 && <More title={`Built-in abilities (${can.prebuilt_count})`}><Rows>{can.prebuilts.map((item) => <Row key={item.name} title={item.name.replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase())} sub={item.description} />)}</Rows></More>}
    </div>
  );
}

function PauseRow({ spaceId, session, bot, merge }: TabProps) {
  const { busy, error, act } = useAct();
  const set = async (paused: boolean) => { const next = await setBotPaused(spaceId, bot.id, paused, session); merge({ bot_paused: next.bot_paused, bot_paused_at: next.bot_paused_at, bot_paused_by: next.bot_paused_by }); };
  return <Row title={`Pause ${bot.name}`} sub={error || "Finishes this step, then waits"}><Switch label={`Pause ${bot.name}`} on={Boolean(bot.bot_paused)} disabled={Boolean(busy)} onChange={(on) => void act("pause", () => set(on), on ? "Paused" : "Working again", () => void set(!on))} /></Row>;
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
    }).catch(() => { throw new Error(`${made.name} was made, but not all limits were copied. Check them in its settings.`); });
    go(`bots/${made.id}`);
  }, "Copied");
  const freeName = async () => {
    const taken = new Set((await listProjects(spaceId, session)).map((one) => one.name.toLowerCase()));
    for (let count = 1; ; count++) { const name = `${bot.name} copy${count > 1 ? ` ${count}` : ""}`; if (!taken.has(name.toLowerCase())) return name; }
  };
  return (
    <div className="n-stack">
      <Rows>
        {bot.viewer_can_pause && <PauseRow {...props} />}
        {edit && <Row title="What clients hear while it is paused" sub="Leave it empty to say nothing"><Input aria-label="What clients hear while it is paused" value={away} maxLength={500} placeholder="We are back tomorrow" style={{ width: 240, maxWidth: "100%" }} onChange={(event) => setAway(event.target.value)} onBlur={() => { if (away.trim() !== (bot.away_message ?? "")) void save({ away_message: away.trim() || null }); }} /></Row>}
        {mine && <GiveAway spaceId={spaceId} session={session} bot={bot} />}
        <Row title="Make a copy" sub="Same job and limits, no memory"><Button tone="line" busy={busy === "copy"} onClick={copy}>Copy</Button></Row>
        <Row title="Memory and skills" sub={`What ${bot.name} remembers and knows how to do`}><Button tone="line" onClick={() => openPanel("memory")}>Memory</Button><Button tone="line" onClick={() => openPanel("skills")}>Skills</Button></Row>
        {bot.viewer_can_pause && <Row title={`Delete ${bot.name}`} sub={`You can get ${bot.name} back for 30 days`}><Button tone="line" onClick={() => confirm({
          title: `Delete ${bot.name}?`, red: true, yes: `Delete ${bot.name}`, no: `Keep ${bot.name}`, typeToConfirm: bot.name.trim(),
          text: `${bot.name} stops working right away. You can get it back from the Bots page for 30 days. After that its files are gone.`,
          run: async () => { await deleteBot(spaceId, bot.id, bot.name.trim(), session); notifyBotListChanged({ spaceId, viewerId: session.endUserId }); if (onGone) onGone(); else go("bots"); },
        })}>Delete</Button></Row>}
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
      <div>
        <More title="Decisions"><Decisions spaceId={spaceId} session={session} botId={bot.id} /></More>
        <More title="Facts for the whole Space"><SharedFacts spaceId={spaceId} session={session} botId={bot.id} /></More>
        <More title="Departments"><Departments spaceId={spaceId} session={session} botId={bot.id} /></More>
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
  const nameOf = (id: string) => { const one = data?.members.find((member) => member.end_user_id === id); return one?.display_name?.trim() || one?.email || "a member"; };
  if (!data) return null;
  if (data.offer) return <Row title={`${bot.name} is offered to ${nameOf(data.offer.to_user_id)}`} sub={error || "They have to accept"}><Button tone="line" busy={Boolean(busy)} onClick={() => void act("cancel", async () => { await actOnBotOwnershipTransfer(spaceId, data.offer!.id, "cancel", session); await reload(); }, "Offer taken back")}>Take back</Button></Row>;
  if (data.members.length === 0) return <Row title={`Give ${bot.name} to someone`} sub="Invite people to this Space first" />;
  return (
    <Row title={`Give ${bot.name} to someone`} sub="They have to accept. Private chats stay with you">
      <Select aria-label="New owner" value={to} style={{ width: "auto", maxWidth: 180 }} onChange={(event) => setTo(event.target.value)}><option value="">Choose a person</option>{data.members.map((one) => <option key={one.end_user_id} value={one.end_user_id}>{nameOf(one.end_user_id)}</option>)}</Select>
      <Button tone="line" disabled={!to} onClick={() => confirm({
        title: `Offer ${bot.name} to ${nameOf(to)}?`, yes: "Send the offer", text: "Once they accept, it is theirs to change. Projects it works in have to invite it again.",
        run: async () => {
          try { await requestBotOwnershipTransfer(spaceId, bot.id, to, session); } catch (cause) {
            if (cause instanceof ApiError && `${cause.errorCode} ${cause.message}`.includes("legacy_project_membership")) throw new Error(`${bot.name} still uses the old way of sharing. A Space admin can update it on the Bots page.`);
            throw cause;
          }
          say(t("t.offerSent")); setTo(""); await reload();
        },
      })}>Offer</Button>
    </Row>
  );
}
