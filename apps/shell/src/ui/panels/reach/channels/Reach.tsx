"use client";

import * as React from "react";
import { ASSISTANT_CHANNELS, resolveAssistantChannels, type AssistantChannelPreferences, type AssistantEmailProvisioning } from "@naelao/agent-sdk";
import { getAssistantChannels, saveAssistantChannels, type AssistantChannelSettings } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Row, Rows, Segment, Select, Switch, useLoad } from "../../../kit";
import { Problem, useAct, useCall, type Where } from "../common";
import { channelName } from "./catalogue";

type Way = "voice" | "web_push" | "whatsapp" | "telegram" | "email" | "phone";
interface Policy { channels: Way[]; timezone: string; quietStart: number; quietEnd: number; allowUrgentDuringQuiet: boolean; allowPhone: boolean; dailyLimit: number }
const WAYS: Array<{ id: Way; label: string }> = [{ id: "voice", label: "The call you're on" }, { id: "web_push", label: "App notification" }, { id: "whatsapp", label: "WhatsApp" }, { id: "telegram", label: "Telegram" }, { id: "email", label: "Email" }, { id: "phone", label: "Phone call" }];
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const minutes = (value: string) => { const [hour, minute] = value.split(":").map(Number); return hour! * 60 + minute!; };
const channelWord = (id: string) => id === "chat" ? "Chat here" : channelName(id);

/** How the bot reaches the person: which way first, and when to keep quiet. Saves as you go. */
export function ReachYou(where: Where) {
  const call = useCall(where);
  const { data, error, reload, setData } = useLoad(async () => (await call<{ policy: Policy }>("delivery-policy")).policy, [call]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={3} />;
  const save = (next: Partial<Policy>) => { const before = data, policy = { ...data, ...next }; setData(policy); void act("save", async () => { try { await call("delivery-policy-set", { policy }, true); } catch (cause) { setData(before); throw cause; } }, "Saved"); };
  const order = [...data.channels.map((id) => WAYS.find((way) => way.id === id)!).filter(Boolean), ...WAYS.filter((way) => !data.channels.includes(way.id))];
  return (
    <>
      <p className="n-grey">It tries the first one that is on, then the next. Only ways you've linked can be used.</p>
      <Rows>{order.map((way) => {
        const at = data.channels.indexOf(way.id);
        return <Row key={way.id} title={way.label} sub={at === 0 ? "First" : at > 0 ? `Number ${at + 1}` : undefined}>
          {at > 0 && <Button size="small" disabled={busy !== null} onClick={() => save({ channels: [way.id, ...data.channels.filter((id) => id !== way.id)] })}>Make first</Button>}
          <Switch on={at >= 0} disabled={busy !== null} label={way.label} onChange={(on) => save({ channels: on ? [...data.channels, way.id] : data.channels.filter((id) => id !== way.id) })} />
        </Row>;
      })}
        <Row title="Call me with news" sub="Your phone company charges for it. A call never approves work."><Switch on={data.allowPhone} disabled={busy !== null} label="Call me with news" onChange={(on) => save({ allowPhone: on })} /></Row>
        <Row title="Urgent news in quiet hours"><Switch on={data.allowUrgentDuringQuiet} disabled={busy !== null} label="Urgent news in quiet hours" onChange={(on) => save({ allowUrgentDuringQuiet: on })} /></Row>
      </Rows>
      <div className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
        <Field label="Quiet from"><Input type="time" defaultValue={clock(data.quietStart)} onBlur={(event) => event.target.value && minutes(event.target.value) !== data.quietStart && save({ quietStart: minutes(event.target.value) })} /></Field>
        <Field label="Until"><Input type="time" defaultValue={clock(data.quietEnd)} onBlur={(event) => event.target.value && minutes(event.target.value) !== data.quietEnd && save({ quietEnd: minutes(event.target.value) })} /></Field>
        <Field label="Most a day"><Input type="number" min={1} max={100} defaultValue={data.dailyLimit} onBlur={(event) => { const limit = Math.min(100, Math.max(1, Math.round(Number(event.target.value)))); if (limit && limit !== data.dailyLimit) save({ dailyLimit: limit }); }} /></Field>
        <Field label="Time zone"><Input defaultValue={data.timezone} onBlur={(event) => event.target.value.trim() && event.target.value.trim() !== data.timezone && save({ timezone: event.target.value.trim() })} /></Field>
      </div>
      <p className="n-small n-grey">Set both times the same for no quiet hours.</p>
      <Problem>{problem}</Problem>
    </>
  );
}

const PROMPTS: Array<{ value: AssistantChannelPreferences["phonePrompt"]; label: string }> = [{ value: "optional", label: "Offer it" }, { value: "recommended", label: "Recommend it" }, { value: "required", label: "Require it" }];
const INBOX: Array<{ value: AssistantEmailProvisioning["defaultMode"]; label: string }> = [{ value: "none", label: "No extra inbox" }, { value: "naelao_managed", label: "One Naelao runs, with a price first" }, { value: "user_connected", label: "Their own AgentMail inbox" }];

function Allowed({ preferences, busy, onSave }: { preferences: AssistantChannelPreferences; busy: boolean; onSave: (next: AssistantChannelPreferences) => void }) {
  return (
    <>
      <Rows>{ASSISTANT_CHANNELS.map((id) => <Row key={id} title={channelWord(id)}><Switch on={preferences.enabled[id]} disabled={busy} label={channelWord(id)} onChange={(on) => onSave({ ...preferences, enabled: { ...preferences.enabled, [id]: on } })} /></Row>)}</Rows>
      <Field label="A phone number during setup"><Select value={preferences.phonePrompt} disabled={busy} onChange={(event) => onSave({ ...preferences, phonePrompt: event.target.value as AssistantChannelPreferences["phonePrompt"] })}>{PROMPTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></Field>
    </>
  );
}

/** Which channels may be used at all. Turning one off here doesn't give up a number or an account. */
export function MayUse({ spaceId, session, projectId, onChange }: Where & { onChange: () => Promise<void> }) {
  return <AllowedFor spaceId={spaceId} session={session} scope={projectId ? { projectId } : {}} onChange={onChange} note="Turning one off keeps the number or account." />;
}
function AllowedFor({ spaceId, session, scope, onChange, note }: Where & { scope: { projectId?: string; projectDefaults?: boolean }; onChange: () => Promise<void>; note: string }) {
  const { data, error, reload, setData } = useLoad(() => getAssistantChannels(spaceId, session, scope), [spaceId, session, scope.projectId, scope.projectDefaults]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={3} />;
  const save = (preferences: Parameters<typeof saveAssistantChannels>[2]["preferences"], done = "Saved") => act("save", async () => { setData(await saveAssistantChannels(spaceId, session, { preferences: preferences ?? {} }, scope)); await onChange(); }, done);
  return (
    <>
      <p className="n-grey">{note}</p>
      <Allowed preferences={data.preferences} busy={busy !== null} onSave={(next) => void save(next)} />
      <Problem>{problem}</Problem>
      <Button size="small" tone="line" disabled={busy !== null} style={{ alignSelf: "flex-start" }} onClick={() => void save({}, "Back to the usual settings")}>Use the usual settings</Button>
    </>
  );
}

/** What new bots start with, and what someone gets who installs this Space as a template. */
export function StartWith({ spaceId, session, settings, onChange }: Where & { settings: AssistantChannelSettings; onChange: () => Promise<void> }) {
  const [who, setWho] = React.useState<"bots" | "space" | "projects">("bots");
  const { busy, error, act } = useAct();
  const defaults = settings.templateDefaults;
  const key = who === "space" ? "spaceAssistant" : "projectAssistants";
  const inbox = defaults.emailProvisioning?.[key]?.defaultMode ?? "none";
  const save = (next: typeof defaults) => act("save", async () => { await saveAssistantChannels(spaceId, session, { templateDefaults: next }); await onChange(); }, "Saved");
  return (
    <>
      <Segment label="Who starts with it" value={who} onChange={setWho} options={[{ value: "bots", label: "New bots" }, { value: "space", label: "Template: Space bot" }, { value: "projects", label: "Template: bots" }]} />
      {who === "bots" ? <AllowedFor spaceId={spaceId} session={session} scope={{ projectDefaults: true }} onChange={onChange} note="Every bot starts with these unless it has its own." /> : (
        <>
          <p className="n-grey">For people who install this Space as a template.</p>
          <Allowed preferences={resolveAssistantChannels(who === "space" ? "space_assistant" : "project_assistant", defaults[key])} busy={busy !== null} onSave={(next) => void save({ ...defaults, [key]: next })} />
          <Field label="Extra inbox" hint="Nothing is bought when they install it. They see a price and decide."><Select value={inbox} disabled={busy !== null} onChange={(event) => { const mode = event.target.value as AssistantEmailProvisioning["defaultMode"]; void save({ ...defaults, emailProvisioning: { ...defaults.emailProvisioning, [key]: { provider: "agentmail", defaultMode: mode, provisionOnCreate: mode === "naelao_managed" } } }); }}>{INBOX.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></Field>
          <Button size="small" tone="line" disabled={busy !== null} style={{ alignSelf: "flex-start" }} onClick={() => void save({ ...defaults, [key]: {} })}>Use the usual settings</Button>
        </>
      )}
      <Problem>{error}</Problem>
    </>
  );
}
