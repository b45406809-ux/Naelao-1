"use client";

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
  const send = () => confirm({ title: `Send this on ${where}?`, text: text.trim(), yes: "Send", run: async () => {
    const result = await replyToChannelExtensionEvent(spaceId, botId, addon.id, event.event_id, text.trim(), session);
    setText(""); await onChange();
    say(result.status === "uncertain" ? t("t.arrivalUnsure", { where }) : t("t.sent"));
  } });
  return (
    <>
      <div className="n-line" style={{ justifyContent: "space-between", flexWrap: "nowrap", alignItems: "flex-start" }}>
        <div><h3>A client on {where}</h3><p className="n-small n-grey">{moment(event.created_at)}, for {botName}</p></div>
        <Menu label="More for this message" items={[
          { label: "Download the conversation", icon: "download", onSelect: () => void act("save", async () => saveFile(new Blob([JSON.stringify(await exportChannelExtensionConversation(spaceId, botId, addon.id, event.event_id, session), null, 2)], { type: "application/json" }), `conversation-${new Date().toISOString().slice(0, 10)}.json`), "Downloaded") },
          !running && { label: "Delete the conversation", icon: "trash", bad: true, onSelect: () => confirm({ title: "Delete this conversation?", text: `It's removed from Naelao for good, with what ${addon.name} remembers of it. Messages in ${where} stay.`, yes: "Delete", red: true, run: async () => { await deleteChannelExtensionConversation(spaceId, botId, addon.id, event.event_id, session); onGone(); await onChange(); say(t("t.conversationGone")); } }) },
        ]} />
      </div>
      <div className="n-line"><Pill {...(item.waiting ? { tone: "orange" as const } : {})}>{clientStatus(event)}</Pill>{due && <Pill {...(due.late ? { tone: "red" as const } : {})}>{due.text}</Pill>}{event.customer_test && <Pill>Your own test</Pill>}</div>
      <Said who="Client">{event.text || "Sent a file"}</Said>
      {event.reply_text && <Said who={botName}>{event.reply_text}</Said>}
      {event.human_reply_text && <Said who="Your team">{event.human_reply_text}</Said>}
      {event.human_reply_status === "uncertain" && <Note tone="warn">It isn&apos;t sure your reply arrived. Look in {where} first.</Note>}
      {event.human_takeover ? !event.human_reply_status && (
        <form className="n-stack" onSubmit={(submit) => { submit.preventDefault(); if (text.trim()) send(); }}>
          <Field label="Your reply" hint={`${botName} stays out of this conversation.`}><TextArea rows={4} maxLength={2000} value={text} onChange={(change) => setText(change.target.value)} /></Field>
          <Button tone="dark" type="submit" disabled={!text.trim()} style={{ alignSelf: "flex-start" }}>Send</Button>
        </form>
      ) : <div className="n-stack" style={{ gap: 6 }}>
        <Button tone="line" busy={busy === "take"} disabled={running} style={{ alignSelf: "flex-start" }} onClick={() => confirm({ title: "Answer this client yourself?", text: `${botName} stops answering in this conversation. You can't hand it back from here.`, yes: "Take over", run: async () => { await takeOverChannelExtensionInboxEvent(spaceId, botId, addon.id, event.event_id, session); await onChange(); say(t("t.yoursNow")); } })}>Answer it yourself</Button>
        {running && <p className="n-small n-grey">{botName} is still working on it.</p>}
      </div>}
      {people.length > 0 && <Field label="Given to"><Select value={event.assigned_to ?? ""} disabled={busy !== null} onChange={(change) => { const to = change.target.value || null; void act("give", async () => { await assignChannelExtensionInboxEvent(spaceId, botId, addon.id, event.event_id, to, event.assigned_to ?? null, session); await onChange(); }, "Saved"); }}>
        <option value="">Nobody yet</option>{people.map((one) => <option key={one.end_user_id} value={one.end_user_id}>{one.end_user_id === session.endUserId ? "You" : one.display_name || one.email || "A teammate"}</option>)}
      </Select></Field>}
      <Problem>{error}</Problem>
      <Notes spaceId={spaceId} session={session} item={item} name={(id) => id === session.endUserId ? "You" : members.data?.find((one) => one.end_user_id === id)?.display_name || "A teammate"} />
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
      <p className="n-small n-grey">Only your team sees this</p>
      {error ? <Problem>{error}</Problem> : !data ? <Loading rows={1} /> : data.map((note) => <Said key={note.note_id} who={`${name(note.actor_id)}, ${moment(note.created_at)}`}>{note.note_text}</Said>)}
      <form className="n-line" onSubmit={(event) => { event.preventDefault(); if (text.trim()) void act("note", async () => { const note = await addChannelExtensionInboxNote(spaceId, item.botId!, item.addon.id, item.event.event_id, text.trim(), session); setData((now) => [...(now ?? []), note]); setText(""); }, "Note added"); }}>
        <Input aria-label="Note for your team" placeholder="Add a note" maxLength={2000} style={{ flex: "1 1 140px", width: "auto" }} value={text} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" tone="line" busy={busy !== null} disabled={!text.trim()}>Add</Button>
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
    <More title="See what it would answer now">
      <Field label="Message" hint="Nothing is sent and your changes aren't kept."><TextArea rows={3} maxLength={2000} value={text} onChange={(event) => setText(event.target.value)} /></Field>
      <Segment label="What it remembers" value={start} onChange={setStart} options={[{ value: "empty", label: "As a new client" }, { value: "current", label: "With what it knows" }]} />
      <Button tone="line" busy={busy !== null} disabled={!canReplay(text)} style={{ alignSelf: "flex-start" }} onClick={() => void act("again", async () => { setResult(null); setResult(await replayChannelExtensionEvent(spaceId, session, { project_id: item.botId!, extension_instance_id: item.addon.id, source_event_id: item.event.event_id, replay_text: text, starting_state: start })); })}>Try it</Button>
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
        <Field key={one.id} label={`${one.name}, ${botName(one.botId)}`}><Select value={now || ""} disabled={busy !== null} onChange={(event) => { const minutes = Number(event.target.value); void act("time", async () => { const saved = await setChannelExtensionInboxSla(spaceId, one.botId, one.id, minutes * 60, session); setData((all) => new Map(all).set(one.id, saved)); }, "Saved"); }}>
          {!now && <option value="" disabled>No target yet</option>}{REPLY_TIMES.map((minutes) => <option key={minutes} value={minutes}>Within {spell(minutes)}</option>)}
        </Select></Field>); })}
      <Problem>{problem}</Problem>
    </>
  );
}
