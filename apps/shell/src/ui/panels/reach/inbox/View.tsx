"use client";

import { t } from "@/lib/i18n/screens/bots";
import * as React from "react";
import type { Project } from "@/lib/api";
import { Button, Empty, Failed, Loading, SearchField, Segment, Select } from "../../../kit";
import { useShell } from "../../../shell/ShellData";
import { CHANNELS, channelName } from "../channels/catalogue";
import { Later, Letter, ListAndOne, moment, Pick, type Where } from "../common";
import { ClientMessage, ReplyTimes } from "./Client";
import { pickItems, type Item, type Show } from "./items";
import { MailedWork, MailMessage, NewEmail } from "./Mail";
import { useInbox } from "./useInbox";

/** Which bots' messages: one bot, or in the Space bot's session all of them. */
export function useMessages({ spaceId, session, projectId }: Where, only?: string) {
  const { bots, spaceBot } = useShell();
  const [who, setWho] = React.useState("");
  const [query, setQuery] = React.useState("");
  const people: Array<{ id: string | undefined; name: string }> = projectId ? [{ id: projectId, name: bots.find((bot) => bot.id === projectId)?.name ?? t("bots.thisBot") }] : [{ id: undefined, name: spaceBot?.name ?? t("bots.spaceBot") }, ...bots.filter((bot: Project) => bot.role !== "space").map((bot) => ({ id: bot.id, name: bot.name }))];
  const inbox = useInbox(spaceId, session, { bots: who ? people.filter((one) => (one.id ?? "space") === who).map((one) => one.id) : people.map((one) => one.id), only, query });
  return { ...inbox, people, who, setWho, query, setQuery, nameOf: (id: string | undefined) => people.find((one) => one.id === id)?.name ?? t("bots.spaceBot") };
}
type Messages = ReturnType<typeof useMessages>;
const KIND: Record<string, string> = { telegram: "#2f7fb8", whatsapp: "#2b8a57", email: "#7a4fb0", slack: "#6b3f72", discord: "#5865c2", phone: "#8a5a2b", website: "#3f6f7a" };

export function Line({ item, box, on, onOpen }: { item: Item; box: Messages; on: boolean; onOpen: () => void }) {
  return <Pick lead={<Letter name={channelName(item.channel)} color={KIND[item.channel]} />} title={item.title.length > 60 ? `${item.title.slice(0, 60).trimEnd()}...` : item.title} sub={[item.sub, box.people.length > 1 && box.nameOf(item.botId), moment(item.at || null)].filter(Boolean).join(", ")} on={on} onOpen={onOpen}>{item.waiting && <span role="img" aria-label={t("bots.waitsYou")} style={{ flex: "none", width: 9, height: 9, borderRadius: 9, background: "rgb(var(--c-orange))" }} />}</Pick>;
}

export function InboxView({ box, only, empty, ...where }: Where & { box: Messages; only?: string; empty: React.ReactNode }) {
  const { spaceId, session, projectId } = where;
  const [show, setShow] = React.useState<Show>("all");
  const [channel, setChannel] = React.useState("");
  const [text, setText] = React.useState("");
  const [open, setOpen] = React.useState<string | null>(null);
  const [writing, setWriting] = React.useState<{ to: string; subject: string; from: string | undefined } | null>(null);
  const { setQuery } = box;
  React.useEffect(() => { const wait = window.setTimeout(() => setQuery(text.trim()), 450); return () => window.clearTimeout(wait); }, [text, setQuery]);
  const items = pickItems(box.items ?? [], { show, channel, text });
  const one = box.items?.find((item) => item.key === open);
  const reload = async () => { await box.reload(); };
  const top = (
    <>
      <div className="n-line">
        <Segment<Show> label={t("bots.whichMsgs")} value={show} onChange={setShow} options={[{ value: "all", label: t("bots.all") }, { value: "you", label: t("bots.needYou") }, { value: "bots", label: t("bots.handled") }]} />
        {!only && <Button tone="line" icon="plus" onClick={() => setWriting({ to: "", subject: "", from: projectId })}>{t("bots.newEmail")}</Button>}
      </div>
      <div className="n-line">
        <div style={{ flex: "2 1 200px" }}><SearchField placeholder={t("bots.searchMsgs")} value={text} onChange={setText} /></div>
        {!only && <Select aria-label={t("bots.channel")} style={{ flex: "1 1 130px", width: "auto" }} value={channel} onChange={(event) => setChannel(event.target.value)}><option value="">{t("bots.everyChannel")}</option>{CHANNELS.filter((item) => item.id !== "voice").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>}
        {box.people.length > 1 && <Select aria-label={t("bots.whoseMsgs")} style={{ flex: "1 1 130px", width: "auto" }} value={box.who} onChange={(event) => { setOpen(null); box.setWho(event.target.value); }}>
          <option value="">{t("bots.everyBotOpt")}</option>{box.people.map((bot) => <option key={bot.id ?? "space"} value={bot.id ?? "space"}>{bot.name}</option>)}
        </Select>}
      </div>
      {!only && <MailedWork {...where} onRead={() => void reload()} />}
    </>
  );
  return (
    <>
      {box.error ? <>{top}<Failed onRetry={() => void reload()}>{box.error}</Failed></> : !box.items ? <>{top}<Loading rows={5} /></> : (
        <ListAndOne top={top} onBack={() => setOpen(null)}
          list={<div className="n-stack" style={{ gap: 2 }}>
            {items.map((item) => <Line key={item.key} item={item} box={box} on={item.key === open} onOpen={() => setOpen(item.key)} />)}
            {items.length === 0 && (box.items.length > 0 || text ? <Empty title={t("bots.nothingFound")}>{t("bots.otherWords")}</Empty> : empty)}
            {box.partly && <Failed onRetry={() => void reload()}>{t("bots.someFailed")}</Failed>}
            {box.more && <Button tone="line" busy={box.busy} style={{ alignSelf: "flex-start", marginTop: 8 }} onClick={() => void box.more?.()}>{t("bots.older")}</Button>}
          </div>}
          one={one && (one.kind === "client" ? <ClientMessage key={one.key} spaceId={spaceId} session={session} item={one} botName={box.nameOf(one.botId)} onChange={reload} onGone={() => setOpen(null)} />
            : <MailMessage key={one.key} spaceId={spaceId} session={session} item={one} onChange={reload} onReply={(to, subject) => setWriting({ to, subject, from: one.botId })} />)} />
      )}
      {box.addons.length > 0 && <Later title={t("bots.howFast")}><ReplyTimes spaceId={spaceId} session={session} addons={box.addons} botName={(id) => box.nameOf(id)} /></Later>}
      {writing && <NewEmail spaceId={spaceId} session={session} bots={box.people} first={writing.from} to={writing.to} subject={writing.subject} onClose={() => setWriting(null)} onDone={async () => { setWriting(null); await reload(); }} />}
    </>
  );
}
