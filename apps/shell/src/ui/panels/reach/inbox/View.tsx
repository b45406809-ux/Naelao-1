"use client";

import * as React from "react";
import { type ManagedServiceDashboard, type Project } from "@/lib/api";
import { Button, Empty, Failed, Loading, SearchField, Segment, Select, useLoad } from "../../../kit";
import { useShell } from "../../../shell/ShellData";
import { CHANNELS, channelName } from "../channels/catalogue";
import { Later, Letter, ListAndOne, moment, Pick, useCall, type Where } from "../common";
import { ClientMessage, ReplyTimes } from "./Client";
import { pickItems, type Item, type Show } from "./items";
import { MailedWork, MailMessage, NewEmail, OtherMessage } from "./Mail";
import { accountsOf, useInbox } from "./useInbox";

/** Which bots' messages: one bot, or in the Space bot's session all of them. */
export function useMessages({ spaceId, session, projectId }: Where, only?: string) {
  const { bots, spaceBot } = useShell();
  const [who, setWho] = React.useState("");
  const [query, setQuery] = React.useState("");
  const people: Array<{ id: string | undefined; name: string }> = projectId ? [{ id: projectId, name: bots.find((bot) => bot.id === projectId)?.name ?? "This bot" }] : [{ id: undefined, name: spaceBot?.name ?? "Space bot" }, ...bots.filter((bot: Project) => bot.role !== "space").map((bot) => ({ id: bot.id, name: bot.name }))];
  const call = useCall({ spaceId, session, projectId });
  const accounts = useLoad(async () => only ? [] : accountsOf(await call<ManagedServiceDashboard>("managed-service-dashboard").catch(() => null)), [call, only]);
  const account = accounts.data?.find((one) => `inbox:${one.id}` === who);
  const inbox = useInbox(spaceId, session, { bots: account ? [] : who ? people.filter((one) => (one.id ?? "space") === who).map((one) => one.id) : people.map((one) => one.id), accounts: account ? [account] : [], only, query });
  return { ...inbox, people, accounts: accounts.data ?? [], who, setWho, query, setQuery, nameOf: (id: string | undefined) => people.find((one) => one.id === id)?.name ?? "Space bot" };
}
type Messages = ReturnType<typeof useMessages>;
const KIND: Record<string, string> = { telegram: "#2f7fb8", whatsapp: "#2b8a57", email: "#7a4fb0", slack: "#6b3f72", discord: "#5865c2", phone: "#8a5a2b", website: "#3f6f7a" };

export function Line({ item, box, on, onOpen }: { item: Item; box: Messages; on: boolean; onOpen: () => void }) {
  return <Pick lead={<Letter name={channelName(item.channel)} color={KIND[item.channel]} />} title={item.title.length > 60 ? `${item.title.slice(0, 60).trimEnd()}...` : item.title} sub={[item.sub, box.people.length > 1 && box.nameOf(item.botId), moment(item.at || null)].filter(Boolean).join(", ")} on={on} onOpen={onOpen}>{item.waiting && <span role="img" aria-label="Waits for you" style={{ flex: "none", width: 9, height: 9, borderRadius: 9, background: "rgb(var(--c-orange))" }} />}</Pick>;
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
  const ofOther = one?.kind === "other" ? box.accounts.find((account) => account.id === one.message.scopeId) : undefined;
  const top = (
    <>
      <div className="n-line">
        <Segment<Show> label="Which messages" value={show} onChange={setShow} options={[{ value: "all", label: "All" }, { value: "you", label: "Need you" }, { value: "bots", label: "Handled" }]} />
        {!only && <Button tone="line" icon="plus" onClick={() => setWriting({ to: "", subject: "", from: projectId })}>New email</Button>}
      </div>
      <div className="n-line">
        <div style={{ flex: "2 1 200px" }}><SearchField placeholder="Search messages" value={text} onChange={setText} /></div>
        {!only && <Select aria-label="Channel" style={{ flex: "1 1 130px", width: "auto" }} value={channel} onChange={(event) => setChannel(event.target.value)}><option value="">Every channel</option>{CHANNELS.filter((item) => item.id !== "voice").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>}
        {(box.people.length > 1 || box.accounts.length > 0) && <Select aria-label="Whose messages" style={{ flex: "1 1 130px", width: "auto" }} value={box.who} onChange={(event) => { setOpen(null); box.setWho(event.target.value); }}>
          <option value="">{box.people.length > 1 ? "Every bot" : box.people[0]!.name}</option>{box.people.length > 1 && box.people.map((bot) => <option key={bot.id ?? "space"} value={bot.id ?? "space"}>{bot.name}</option>)}
          {box.accounts.map((account, index) => <option key={account.id} value={`inbox:${account.id}`}>AgentMail inbox{box.accounts.length > 1 ? ` ${index + 1}` : ""}{account.projectId ? `, ${box.nameOf(account.projectId)}` : ""}</option>)}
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
            {items.length === 0 && (box.items.length > 0 || text ? <Empty title="Nothing found">Try other words or filters.</Empty> : empty)}
            {box.partly && <Failed onRetry={() => void reload()}>Some messages couldn&apos;t be loaded.</Failed>}
            {box.more && <Button tone="line" busy={box.busy} style={{ alignSelf: "flex-start", marginTop: 8 }} onClick={() => void box.more?.()}>Show older</Button>}
          </div>}
          one={one && (one.kind === "client" ? <ClientMessage key={one.key} spaceId={spaceId} session={session} item={one} botName={box.nameOf(one.botId)} onChange={reload} onGone={() => setOpen(null)} />
            : one.kind === "mail" ? <MailMessage key={one.key} spaceId={spaceId} session={session} item={one} onChange={reload} onReply={(to, subject) => setWriting({ to, subject, from: one.botId })} />
              : <OtherMessage key={one.key} spaceId={spaceId} session={session} item={one} account={ofOther} />)} />
      )}
      {box.addons.length > 0 && <Later title="How fast clients hear back"><ReplyTimes spaceId={spaceId} session={session} addons={box.addons} botName={(id) => box.nameOf(id)} /></Later>}
      {writing && <NewEmail spaceId={spaceId} session={session} bots={box.people} first={writing.from} to={writing.to} subject={writing.subject} onClose={() => setWriting(null)} onDone={async () => { setWriting(null); await reload(); }} />}
    </>
  );
}
