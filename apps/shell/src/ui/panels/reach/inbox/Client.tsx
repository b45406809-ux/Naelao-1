"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { addChannelExtensionInboxNote, assignChannelExtensionInboxEvent, deleteChannelExtensionConversation, exportChannelExtensionConversation, getChannelExtensionInboxSla, listChannelExtensionInboxNotes, listSpaceMembers, replayChannelExtensionEvent, replyToChannelExtensionEvent, setChannelExtensionInboxSla, takeOverChannelExtensionInboxEvent, type ChannelExtensionInboxSla, type ChannelExtensionReplayResult, type SessionCredentials } from "@/lib/api";
import { Button, Field, Input, Loading, Menu, More, Note, Pill, Segment, Select, TextArea, useFeedback, useLoad } from "../../../kit";
import { moment, Problem, saveFile, useAct } from "../common";
import { channelName } from "../channels/catalogue";
import { Outcome } from "../channels/WhatsAppPeople";
import { answerBy, busyEvent, canReplay, clientStatus, REPLY_TIMES, spell, type ClientItem } from "./items";
import type { Addon } from "./useInbox";

interface Scope { spaceId: string; session: SessionCredentials }
const Said = ({ who, children }: { who: string; children: React.ReactNode }) => <div><p className="n-small n-grey">{who}</p><p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{children}</p></div>;

/** One client message: what they wrote, what was answered, and answering yourself. */
export function ClientMessage({ spaceId, session, item, botName, onChange, onGone }: Scope & { item: ClientItem; botName: string; onChange: () => Promise<void>; onGone: () => void }) {
  const { event, addon } = item, botId = item.botId!;
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const [text, setText] = React.useState("");
  const members = useLoad(() => listSpaceMembers(spaceId, session), [spaceId, session]);
  const people = (members.data ?? []).filter((one) => one.status === "active" && (one.role as string) !== "viewer");
  const due = event.human_reply_status || event.status === "sent" ? null : answerBy(event.response_due_at, Date.now());
  const where = channelName(event.channel);
  const running = busyEvent(event);
  const send = () => confirm({ title: st("bots.sendOnQ", { where }), text: text.trim(), yes: st("bots.send"), run: async () => {
    const result = await replyToChannelExtensionEvent(spaceId, botId, addon.id, event.event_id, text.trim(), session);
    setText(""); await onChange();
    say(result.status === "uncertain" ? t("t.arrivalUnsure", { where }) : t("t.sent"));
  } });
  return (
    <>
      <div className="n-line" style={{ justifyContent: "space-between", flexWrap: "nowrap", alignItems: "flex-start" }}>
        <div><h3>{st("bots.clientOn", { where })}</h3><p className="n-small n-grey">{st("bots.whenFor", { time: moment(event.created_at), bot: botName })}</p></div>
        <Menu label={st("bots.moreMsg")} items={[
          { label: st("bots.dlConv"), icon: "download", onSelect: () => void act("save", async () => saveFile(new Blob([JSON.stringify(await exportChannelExtensionConversation(spaceId, botId, addon.id, event.event_id, session), null, 2)], { type: "application/json" }), `conversation-${new Date().toISOString().slice(0, 10)}.json`), st("bots.downloaded")) },
          !running && { label: st("bots.delConv"), icon: "trash", bad: true, onSelect: () => confirm({ title: st("bots.delConvQ"), text: st("bots.delConvText", { name: addon.name, where }), yes: st("bots.delete"), red: true, run: async () => { await deleteChannelExtensionConversation(spaceId, botId, addon.id, event.event_id, session); onGone(); await onChange(); say(t("t.conversationGone")); } }) },
        ]} />
      </div>
      <div className="n-line"><Pill {...(item.waiting ? { tone: "orange" as const } : {})}>{clientStatus(event)}</Pill>{due && <Pill {...(due.late ? { tone: "red" as const } : {})}>{due.text}</Pill>}{event.customer_test && <Pill>{st("bots.ownTest")}</Pill>}</div>
      <Said who={st("bots.client")}>{event.text || st("bots.sentFile")}</Said>
      {event.reply_text && <Said who={botName}>{event.reply_text}</Said>}
      {event.human_reply_text && <Said who={st("bots.yourTeam")}>{event.human_reply_text}</Said>}
      {event.human_reply_status === "uncertain" && <Note tone="warn">{st("bots.unsureLook", { where })}</Note>}
      {event.human_takeover ? !event.human_reply_status && (
        <form className="n-stack" onSubmit={(submit) => { submit.preventDefault(); if (text.trim()) send(); }}>
          <Field label={st("bots.yourReply")} hint={st("bots.staysOut", { bot: botName })}><TextArea rows={4} maxLength={2000} value={text} onChange={(change) => setText(change.target.value)} /></Field>
          <Button tone="dark" type="submit" disabled={!text.trim()} style={{ alignSelf: "flex-start" }}>{st("bots.send")}</Button>
        </form>
      ) : <div className="n-stack" style={{ gap: 6 }}>
        <Button tone="line" busy={busy === "take"} disabled={running} style={{ alignSelf: "flex-start" }} onClick={() => confirm({ title: st("bots.answerSelfQ"), text: st("bots.answerSelf.text", { bot: botName }), yes: st("bots.takeOverBtn"), run: async () => { await takeOverChannelExtensionInboxEvent(spaceId, botId, addon.id, event.event_id, session); await onChange(); say(t("t.yoursNow")); } })}>{st("bots.answerIt")}</Button>
        {running && <p className="n-small n-grey">{st("bots.stillWorking", { bot: botName })}</p>}
      </div>}
      {people.length > 0 && <Field label={st("bots.givenTo")}><Select value={event.assigned_to ?? ""} disabled={busy !== null} onChange={(change) => { const to = change.target.value || null; void act("give", async () => { await assignChannelExtensionInboxEvent(spaceId, botId, addon.id, event.event_id, to, event.assigned_to ?? null, session); await onChange(); }, st("bots.saved")); }}>
        <option value="">{st("bots.nobodyYet")}</option>{people.map((one) => <option key={one.end_user_id} value={one.end_user_id}>{one.end_user_id === session.endUserId ? st("bots.you") : one.display_name || one.email || st("bots.teammate")}</option>)}
      </Select></Field>}
      <Problem>{error}</Problem>
      <Notes spaceId={spaceId} session={session} item={item} name={(id) => id === session.endUserId ? st("bots.you") : members.data?.find((one) => one.end_user_id === id)?.display_name || st("bots.teammate")} />
      {event.channel === "whatsapp" && <Again spaceId={spaceId} session={session} item={item} />}
    </>
  );
}

function Notes({ spaceId, session, item, name }: Scope & { item: ClientItem; name: (id: string) => string }) {
  const { data, error, setData } = useLoad(() => listChannelExtensionInboxNotes(spaceId, item.botId!, item.addon.id, item.event.event_id, session), [spaceId, session, item.key]);
  const { busy, error: problem, act } = useAct();
  const [text, setText] = React.useState("");
  return (
    <div className="n-stack" style={{ gap: 10, padding: 14, borderRadius: 14, background: "var(--soft)" }}>
      <p className="n-small n-grey">{st("bots.teamSees")}</p>
      {error ? <Problem>{error}</Problem> : !data ? <Loading rows={1} /> : data.map((note) => <Said key={note.note_id} who={`${name(note.actor_id)}, ${moment(note.created_at)}`}>{note.note_text}</Said>)}
      <form className="n-line" onSubmit={(event) => { event.preventDefault(); if (text.trim()) void act("note", async () => { const note = await addChannelExtensionInboxNote(spaceId, item.botId!, item.addon.id, item.event.event_id, text.trim(), session); setData((now) => [...(now ?? []), note]); setText(""); }, st("bots.noteAdded")); }}>
        <Input aria-label={st("bots.teamNote")} placeholder={st("bots.addNote")} maxLength={2000} style={{ flex: "1 1 140px", width: "auto" }} value={text} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" tone="line" busy={busy !== null} disabled={!text.trim()}>{st("bots.add")}</Button>
      </form>
      <Problem>{problem}</Problem>
    </div>
  );
}

/** Run the same message again without sending anything, to see what the add-on would do now. */
function Again({ spaceId, session, item }: Scope & { item: ClientItem }) {
  const [text, setText] = React.useState(item.event.text);
  const [start, setStart] = React.useState<"empty" | "current">("empty");
  const [result, setResult] = React.useState<ChannelExtensionReplayResult | null>(null);
  const { busy, error, act } = useAct();
  return (
    <More title={st("bots.seeNow")}>
      <Field label={st("bots.message")} hint={st("bots.nothingKept")}><TextArea rows={3} maxLength={2000} value={text} onChange={(event) => setText(event.target.value)} /></Field>
      <Segment label={st("bots.ad.remembers")} value={start} onChange={setStart} options={[{ value: "empty", label: st("bots.asNew") }, { value: "current", label: st("bots.withKnown") }]} />
      <Button tone="line" busy={busy !== null} disabled={!canReplay(text)} style={{ alignSelf: "flex-start" }} onClick={() => void act("again", async () => { setResult(null); setResult(await replayChannelExtensionEvent(spaceId, session, { project_id: item.botId!, extension_instance_id: item.addon.id, source_event_id: item.event.event_id, replay_text: text, starting_state: start })); })}>{st("bots.tryIt")}</Button>
      <Problem>{error}</Problem>
      {result && <Outcome result={result} />}
    </More>
  );
}

/** How fast clients should hear back, for each add-on. */
export function ReplyTimes({ spaceId, session, addons, botName }: Scope & { addons: Addon[]; botName: (id: string) => string }) {
  const { data, error, setData } = useLoad(async () => new Map<string, ChannelExtensionInboxSla | null>(await Promise.all(addons.map(async (one) => [one.id, await getChannelExtensionInboxSla(spaceId, one.botId, one.id, session)] as const))), [spaceId, session, addons]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Problem>{error}</Problem>;
  if (!data) return <Loading rows={1} />;
  return (
    <>
      {addons.map((one) => { const now = (data.get(one.id)?.first_response_seconds ?? 0) / 60; return (
        <Field key={one.id} label={`${one.name}, ${botName(one.botId)}`}><Select value={now || ""} disabled={busy !== null} onChange={(event) => { const minutes = Number(event.target.value); void act("time", async () => { const saved = await setChannelExtensionInboxSla(spaceId, one.botId, one.id, minutes * 60, session); setData((all) => new Map(all).set(one.id, saved)); }, st("bots.saved")); }}>
          {!now && <option value="" disabled>{st("bots.noTarget")}</option>}{REPLY_TIMES.map((minutes) => <option key={minutes} value={minutes}>{st("bots.within", { time: spell(minutes) })}</option>)}
        </Select></Field>); })}
      <Problem>{problem}</Problem>
    </>
  );
}
