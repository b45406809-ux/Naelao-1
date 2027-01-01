"use client";

import { t } from "@/lib/i18n/screens/bots";
import * as React from "react";
import { ASSISTANT_CHANNELS, resolveAssistantChannels, type AssistantChannelPreferences } from "@naelao/agent-sdk";
import { getAssistantChannels, saveAssistantChannels, type AssistantChannelSettings } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Row, Rows, Segment, Select, Switch, useLoad } from "../../../kit";
import { Problem, useAct, useCall, type Where } from "../common";
import { channelName } from "./catalogue";

type Way = "voice" | "web_push" | "whatsapp" | "telegram" | "email" | "phone";
interface Policy { channels: Way[]; timezone: string; quietStart: number; quietEnd: number; allowUrgentDuringQuiet: boolean; allowPhone: boolean; dailyLimit: number }
const WAYS: Array<{ id: Way; label: string }> = [{ id: "voice", get label() { return t("bots.way.voice"); } }, { id: "web_push", get label() { return t("bots.way.push"); } }, { id: "whatsapp", label: "WhatsApp" }, { id: "telegram", label: "Telegram" }, { id: "email", get label() { return t("bots.ch.email.n"); } }, { id: "phone", get label() { return t("bots.way.phone"); } }];
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const minutes = (value: string) => { const [hour, minute] = value.split(":").map(Number); return hour! * 60 + minute!; };
const channelWord = (id: string) => id === "chat" ? t("bots.chatHere") : channelName(id);

/** How the bot reaches the person: which way first, and when to keep quiet. Saves as you go. */
export function ReachYou(where: Where) {
  const call = useCall(where);
  const { data, error, reload, setData } = useLoad(async () => (await call<{ policy: Policy }>("delivery-policy")).policy, [call]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={3} />;
  const save = (next: Partial<Policy>) => { const before = data, policy = { ...data, ...next }; setData(policy); void act("save", async () => { try { await call("delivery-policy-set", { policy }, true); } catch (cause) { setData(before); throw cause; } }, t("bots.saved")); };
  const order = [...data.channels.map((id) => WAYS.find((way) => way.id === id)!).filter(Boolean), ...WAYS.filter((way) => !data.channels.includes(way.id))];
  return (
    <>
      <p className="n-grey">{t("bots.tries")}</p>
      <Rows>{order.map((way) => {
        const at = data.channels.indexOf(way.id);
        return <Row key={way.id} title={way.label} sub={at === 0 ? t("bots.first") : at > 0 ? t("bots.numberN", { n: at + 1 }) : undefined}>
          {at > 0 && <Button size="small" disabled={busy !== null} onClick={() => save({ channels: [way.id, ...data.channels.filter((id) => id !== way.id)] })}>{t("bots.makeFirst")}</Button>}
          <Switch on={at >= 0} disabled={busy !== null} label={way.label} onChange={(on) => save({ channels: on ? [...data.channels, way.id] : data.channels.filter((id) => id !== way.id) })} />
        </Row>;
      })}
        <Row title={t("bots.callNews")} sub={t("bots.callNews.b")}><Switch on={data.allowPhone} disabled={busy !== null} label={t("bots.callNews")} onChange={(on) => save({ allowPhone: on })} /></Row>
        <Row title={t("bots.urgentQuiet")}><Switch on={data.allowUrgentDuringQuiet} disabled={busy !== null} label={t("bots.urgentQuiet")} onChange={(on) => save({ allowUrgentDuringQuiet: on })} /></Row>
      </Rows>
      <div className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
        <Field label={t("bots.quietFrom")}><Input type="time" defaultValue={clock(data.quietStart)} onBlur={(event) => event.target.value && minutes(event.target.value) !== data.quietStart && save({ quietStart: minutes(event.target.value) })} /></Field>
        <Field label={t("bots.until")}><Input type="time" defaultValue={clock(data.quietEnd)} onBlur={(event) => event.target.value && minutes(event.target.value) !== data.quietEnd && save({ quietEnd: minutes(event.target.value) })} /></Field>
        <Field label={t("bots.mostDay")}><Input type="number" min={1} max={100} defaultValue={data.dailyLimit} onBlur={(event) => { const limit = Math.min(100, Math.max(1, Math.round(Number(event.target.value)))); if (limit && limit !== data.dailyLimit) save({ dailyLimit: limit }); }} /></Field>
        <Field label={t("bots.timeZone")}><Input defaultValue={data.timezone} onBlur={(event) => event.target.value.trim() && event.target.value.trim() !== data.timezone && save({ timezone: event.target.value.trim() })} /></Field>
      </div>
      <p className="n-small n-grey">{t("bots.sameTimes")}</p>
      <Problem>{problem}</Problem>
    </>
  );
}

const PROMPTS: Array<{ value: AssistantChannelPreferences["phonePrompt"]; label: string }> = [{ value: "optional", get label() { return t("bots.pp.offer"); } }, { value: "recommended", get label() { return t("bots.pp.rec"); } }, { value: "required", get label() { return t("bots.pp.req"); } }];

function Allowed({ preferences, busy, onSave }: { preferences: AssistantChannelPreferences; busy: boolean; onSave: (next: AssistantChannelPreferences) => void }) {
  return (
    <>
      <Rows>{ASSISTANT_CHANNELS.map((id) => <Row key={id} title={channelWord(id)}><Switch on={preferences.enabled[id]} disabled={busy} label={channelWord(id)} onChange={(on) => onSave({ ...preferences, enabled: { ...preferences.enabled, [id]: on } })} /></Row>)}</Rows>
      <Field label={t("bots.setupPhone")}><Select value={preferences.phonePrompt} disabled={busy} onChange={(event) => onSave({ ...preferences, phonePrompt: event.target.value as AssistantChannelPreferences["phonePrompt"] })}>{PROMPTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></Field>
    </>
  );
}

/** Which channels may be used at all. Turning one off here doesn't give up a number or an account. */
export function MayUse({ spaceId, session, projectId, onChange }: Where & { onChange: () => Promise<void> }) {
  return <AllowedFor spaceId={spaceId} session={session} scope={projectId ? { projectId } : {}} onChange={onChange} note={t("bots.keeps")} />;
}
function AllowedFor({ spaceId, session, scope, onChange, note }: Where & { scope: { projectId?: string; projectDefaults?: boolean }; onChange: () => Promise<void>; note: string }) {
  const { data, error, reload, setData } = useLoad(() => getAssistantChannels(spaceId, session, scope), [spaceId, session, scope.projectId, scope.projectDefaults]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={3} />;
  const save = (preferences: Parameters<typeof saveAssistantChannels>[2]["preferences"], done = t("bots.saved")) => act("save", async () => { setData(await saveAssistantChannels(spaceId, session, { preferences: preferences ?? {} }, scope)); await onChange(); }, done);
  return (
    <>
      <p className="n-grey">{note}</p>
      <Allowed preferences={data.preferences} busy={busy !== null} onSave={(next) => void save(next)} />
      <Problem>{problem}</Problem>
      <Button size="small" tone="line" disabled={busy !== null} style={{ alignSelf: "flex-start" }} onClick={() => void save({}, t("bots.usualBack"))}>{t("bots.usualUse")}</Button>
    </>
  );
}

/** What new bots start with, and what someone gets who installs this Space as a template. */
export function StartWith({ spaceId, session, settings, onChange }: Where & { settings: AssistantChannelSettings; onChange: () => Promise<void> }) {
  const [who, setWho] = React.useState<"bots" | "space" | "projects">("bots");
  const { busy, error, act } = useAct();
  const defaults = settings.templateDefaults;
  const key = who === "space" ? "spaceAssistant" : "projectAssistants";
  const save = (next: typeof defaults) => act("save", async () => { await saveAssistantChannels(spaceId, session, { templateDefaults: next }); await onChange(); }, t("bots.saved"));
  return (
    <>
      <Segment label={t("bots.sw.label")} value={who} onChange={setWho} options={[{ value: "bots", label: t("bots.sw.bots") }, { value: "space", label: t("bots.sw.space") }, { value: "projects", label: t("bots.sw.projects") }]} />
      {who === "bots" ? <AllowedFor spaceId={spaceId} session={session} scope={{ projectDefaults: true }} onChange={onChange} note={t("bots.sw.note")} /> : (
        <>
          <p className="n-grey">{t("bots.sw.tpl")}</p>
          <Allowed preferences={resolveAssistantChannels(who === "space" ? "space_assistant" : "project_assistant", defaults[key])} busy={busy !== null} onSave={(next) => void save({ ...defaults, [key]: next })} />
          <Button size="small" tone="line" disabled={busy !== null} style={{ alignSelf: "flex-start" }} onClick={() => void save({ ...defaults, [key]: {} })}>{t("bots.usualUse")}</Button>
        </>
      )}
      <Problem>{error}</Problem>
    </>
  );
}
