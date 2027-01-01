"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import {
  ApiError, assistantMailApi, decideLearning, deleteAssistantMemory, deleteDomainGlossary, editAssistantMemory, getAssistantMemory, getDomainGlossary, listLearnings, putDomainGlossary,
  type DomainGlossaryEntry, type LearningSuggestion, type MemoryFact, type Project,
} from "@/lib/api";
import { BotTile } from "../avatar";
import { saveText } from "../chat/cards";
import { Button, Empty, Failed, Field, IconButton, Input, Loading, Menu, More, Note, PanelHead, Row, Rows, SearchField, Segment, Switch, TextArea, useLoad } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { clockOf, filterMemory, factSentence, memoryText, minutesOf, shortTime } from "./bots/logic";
import { useAct, useRights, type Scope } from "./bots/parts";
import type { PanelProps } from "./registry";

type Tab = "facts" | "team" | "words";
const PAGE = 30;

export default function Memory({ spaceId, session, bot, small }: PanelProps) {
  const { bots } = useShell();
  const [tab, setTab] = React.useState<Tab>("facts");
  const own = bot && bot.role !== "space" ? bot : undefined;
  const scope = { spaceId, session };
  if (small) return <div className="n-stack"><PanelHead title={t("panelsB.memory.title")} /><Facts {...scope} small /></div>;
  return (
    <div className="n-stack">
      <PanelHead title={own ? t("panelsB.memory.ofBot", { name: own.name }) : t("panelsB.memory.ofBots")}><Segment label={t("panelsB.memory.whatToShow")} value={tab} options={[{ value: "facts", label: t("panelsB.memory.tabYou") }, { value: "team", label: t("panelsB.memory.tabTeam") }, { value: "words", label: t("panelsB.memory.tabWords") }]} onChange={setTab} /></PanelHead>
      {tab === "facts" ? <Facts {...scope} projectId={own?.id} /> : tab === "team" ? <TeamFacts {...scope} bots={own ? [own] : bots} /> : <Words {...scope} />}
    </div>
  );
}

function Facts({ spaceId, session, small, projectId }: Scope & { small?: boolean; projectId?: string | undefined }) {
  const { draft } = useSession();
  const { busy, error: failed, act } = useAct();
  const { data, error, reload } = useLoad(() => getAssistantMemory(spaceId, session, 2000), [spaceId]);
  const [search, setSearch] = React.useState("");
  const [drawn, setDrawn] = React.useState(PAGE);
  const [edit, setEdit] = React.useState<{ id: string; text: string } | null>(null);
  if (error && !data) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={small ? 2 : 4} />;
  const found = filterMemory(data, search);
  const row = (fact: MemoryFact) => edit && edit.id === fact.id ? (
    <form key={fact.id} className="n-stack" style={{ padding: "12px 0", gap: 8 }} onSubmit={(event) => { event.preventDefault(); void act(edit.id, async () => { await editAssistantMemory(spaceId, edit.id, edit.text.trim(), session); await reload(); }, t("panelsB.memory.saved")).then((ok) => { if (ok) setEdit(null); }); }}>
      <TextArea autoFocus rows={2} aria-label={t("panelsB.memory.whatRemember")} value={edit.text} onChange={(event) => setEdit({ id: edit.id, text: event.target.value })} />
      <span className="n-line"><Button type="submit" tone="dark" size="small" busy={busy === edit.id} disabled={!edit.text.trim()}>{t("panelsB.memory.save")}</Button><Button size="small" onClick={() => setEdit(null)}>{t("panelsB.memory.cancel")}</Button></span>
    </form>
  ) : (
    <Row key={fact.id ?? `${fact.source ?? fact.category}:${fact.key}`} title={memoryText(fact)} sub={fact.source_chat ? t("panelsB.memory.from", { chat: fact.source_chat }) : fact.key.replaceAll(/[_-]/g, " ")}>
      {!small && fact.id && fact.editable && <IconButton icon="edit" label={t("panelsB.memory.changeFact", { fact: memoryText(fact) })} onClick={() => setEdit({ id: fact.id!, text: memoryText(fact) })} />}
      {!small && fact.id && fact.deletable && <Button tone="line" busy={busy === fact.id} onClick={() => void act(fact.id!, async () => { await deleteAssistantMemory(spaceId, fact.category, fact.id!, session); await reload(); }, t("panelsB.memory.forgotten"))}>{t("panelsB.memory.forget")}</Button>}
    </Row>
  );
  return (
    <div className="n-stack">
      {data.length === 0 ? <Empty title={t("panelsB.memory.emptyTitle")}><span>{t("panelsB.memory.emptyText")}</span><Button tone="line" onClick={() => draft("Please remember that ")}>{t("panelsB.memory.tellIt")}</Button></Empty> : <>
        {!small && (data.length > 6 || search) && <SearchField value={search} onChange={setSearch} placeholder={t("panelsB.memory.search")} />}
        {found.length === 0 ? <Empty title={t("panelsB.memory.noMatch")} /> : <Rows>{found.slice(0, small ? 5 : drawn).map(row)}</Rows>}
        {!small && <span className="n-line">{found.length > drawn && <Button tone="line" onClick={() => setDrawn(drawn + PAGE)}>{t("panelsB.memory.showMore")}</Button>}<Button onClick={() => draft("Please remember that ")} icon="plus">{t("panelsB.memory.rememberSomething")}</Button><Button icon="download" onClick={() => saveText("memory.json", JSON.stringify(data, null, 2), "application/json")}>{t("panelsB.memory.downloadAll")}</Button></span>}
      </>}
      {failed && <Note tone="bad">{failed}</Note>}
      {!small && <More title={t("panelsB.memory.howReaches")}><Reaching spaceId={spaceId} session={session} projectId={projectId} /></More>}
    </div>
  );
}

interface TeamFact { bot: Project; row: LearningSuggestion }

/** Things people taught a bot for everyone. A new one waits for the bot's owner or an admin. */
function TeamFacts({ spaceId, session, bots }: Scope & { bots: Project[] }) {
  const { busy, error: failed, act } = useAct();
  const ids = bots.map((bot) => bot.id).join(",");
  const { data, error, reload } = useLoad(async () => {
    const waiting: TeamFact[] = [], kept: TeamFact[] = [];
    let refused = 0, broken: unknown = null;
    await Promise.all(bots.slice(0, 30).map(async (bot) => {
      try {
        const [pending, decided] = await Promise.all([listLearnings(spaceId, bot.id, session), listLearnings(spaceId, bot.id, session, "decided")]);
        waiting.push(...pending.map((row) => ({ bot, row }))); kept.push(...decided.filter((row) => row.status === "approved").map((row) => ({ bot, row })));
      } catch (cause) { if (cause instanceof ApiError && cause.status === 403) refused++; else broken = cause; }
    }));
    if (broken && waiting.length + kept.length === 0) throw broken;
    const newest = (a: TeamFact, b: TeamFact) => b.row.created_at.localeCompare(a.row.created_at);
    return { waiting: waiting.sort(newest), kept: kept.sort(newest), refused: bots.length > 0 && refused === bots.length };
  }, [spaceId, ids]);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading />;
  const face = (bot: Project) => <BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} size={30} />;
  const decide = ({ bot, row }: TeamFact, answer: "approve" | "reject") => void act(`${row.id}:${answer}`, async () => { try { await decideLearning(spaceId, bot.id, row.id, answer, session); } finally { await reload(); } }, answer === "approve" ? t("panelsB.memory.keptTeam") : t("panelsB.memory.notKept"));
  return (
    <div className="n-stack">
      {data.refused ? <Note>{t("panelsB.memory.ownerOnly")}</Note> : data.waiting.length + data.kept.length === 0 ? <Empty title={t("panelsB.memory.teamEmpty")}><span>{t("panelsB.memory.teamEmptyText")}</span></Empty> : null}
      {data.waiting.length > 0 && <Rows label={t("panelsB.memory.waitingOk")}>{data.waiting.map((item) => <Row key={item.row.id} lead={face(item.bot)} title={factSentence(item.row)} sub={`${item.bot.name}, ${shortTime(item.row.created_at)}`}>
        <Button busy={busy === `${item.row.id}:reject`} onClick={() => decide(item, "reject")}>{t("panelsB.memory.no")}</Button><Button tone="line" busy={busy === `${item.row.id}:approve`} onClick={() => decide(item, "approve")}>{t("panelsB.memory.keep")}</Button>
      </Row>)}</Rows>}
      {data.kept.length > 0 && <Rows label={t("panelsB.memory.teamKnows")}>{data.kept.map((item) => <Row key={item.row.id} lead={face(item.bot)} title={factSentence(item.row)} sub={`${item.bot.name}, ${shortTime(item.row.created_at)}`} />)}</Rows>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

/** The Space's own words, looked up exactly as written. */
function Words({ spaceId, session }: Scope) {
  const { admin } = useRights();
  const { busy, error: failed, act } = useAct();
  const { data, error, reload } = useLoad(() => getDomainGlossary(spaceId, session), [spaceId]);
  const [entry, setEntry] = React.useState<DomainGlossaryEntry | null>(null);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading />;
  const save = () => entry && void act("save", async () => { await putDomainGlossary(spaceId, session, { term: entry.term.trim(), meaning: entry.meaning.trim(), locale: entry.locale.trim() || "und", ...(entry.notes?.trim() ? { notes: entry.notes.trim() } : {}) }); await reload(); }, t("panelsB.memory.saved")).then((ok) => { if (ok) setEntry(null); });
  return (
    <div className="n-stack">
      {data.length === 0 && !entry ? <Empty title={t("panelsB.memory.wordsEmpty")}><span>{t("panelsB.memory.wordsEmptyText")}</span></Empty>
        : <Rows>{data.map((one) => <Row key={`${one.locale}:${one.term}`} title={one.term} sub={[one.meaning, one.notes, one.locale !== "und" ? one.locale : ""].filter(Boolean).join(" · ")}>{admin && <Menu label={t("panelsB.memory.moreFor", { term: one.term })} items={[{ label: t("panelsB.memory.change"), icon: "edit", onSelect: () => setEntry(one) }, { label: t("panelsB.memory.remove"), icon: "trash", bad: true, onSelect: () => void act(one.term, async () => { await deleteDomainGlossary(spaceId, session, one.term, one.locale); await reload(); }, t("panelsB.memory.removed"), () => void putDomainGlossary(spaceId, session, one).then(reload)) }]} />}</Row>)}</Rows>}
      {entry ? <form className="n-stack" onSubmit={(event) => { event.preventDefault(); save(); }}>
        <Field label={t("panelsB.memory.word")}><Input autoFocus value={entry.term} maxLength={160} onChange={(event) => setEntry({ ...entry, term: event.target.value })} /></Field>
        <Field label={t("panelsB.memory.means")}><Input value={entry.meaning} maxLength={1000} onChange={(event) => setEntry({ ...entry, meaning: event.target.value })} /></Field>
        <More title={t("panelsB.memory.langNotes")}><Field label={t("panelsB.memory.langCode")} hint={t("panelsB.memory.langHint")}><Input value={entry.locale === "und" ? "" : entry.locale} maxLength={32} onChange={(event) => setEntry({ ...entry, locale: event.target.value })} /></Field><Field label={t("panelsB.memory.whenUse")}><Input value={entry.notes ?? ""} maxLength={500} onChange={(event) => setEntry({ ...entry, notes: event.target.value })} /></Field></More>
        <span className="n-line"><Button type="submit" tone="dark" busy={busy === "save"} disabled={!entry.term.trim() || !entry.meaning.trim()}>{t("panelsB.memory.save")}</Button><Button onClick={() => setEntry(null)}>{t("panelsB.memory.cancel")}</Button></span>
      </form> : admin && <span><Button tone="line" icon="plus" onClick={() => setEntry({ term: "", meaning: "", locale: "und" })}>{t("panelsB.memory.addWord")}</Button></span>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

const WAYS = [["voice", () => t("panelsB.memory.way.voice")], ["web_push", () => t("panelsB.memory.way.push")], ["whatsapp", () => "WhatsApp"], ["telegram", () => "Telegram"], ["email", () => t("panelsB.memory.way.email")], ["phone", () => t("panelsB.memory.way.phone")]] as const;
interface Policy { channels: string[]; timezone: string; quietStart: number; quietEnd: number; allowUrgentDuringQuiet: boolean; allowPhone: boolean; dailyLimit: number }

/** How a bot may reach this person when they are not in the app. */
function Reaching({ spaceId, session, projectId }: Scope & { projectId?: string | undefined }) {
  const place = projectId ? { projectId } : {};
  const { busy, error: failed, act } = useAct();
  const { data, error, reload, setData } = useLoad(async () => (await assistantMailApi<{ policy: Policy }>(spaceId, session, { action: "delivery-policy", ...place })).policy, [spaceId, projectId]);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={2} />;
  const save = (patch: Partial<Policy>) => { const next = { ...data, ...patch }; setData(next); void act("save", () => assistantMailApi(spaceId, session, { action: "delivery-policy-set", ...place, policy: next }, true), t("panelsB.memory.saved")).then((ok) => { if (!ok) setData(data); }); };
  const lock = Boolean(busy), quiet = data.quietStart !== data.quietEnd;
  return (
    <div className="n-stack">
      <p className="n-lead">{t("panelsB.memory.onlyYou")}</p>
      <Rows>
        {[...WAYS].sort(([a], [b]) => (data.channels.indexOf(a) + 99) % 99 - (data.channels.indexOf(b) + 99) % 99).map(([key, word]) => { const at = data.channels.indexOf(key), label = word(); return <Row key={key} title={label}>
          {at > 0 && <Button size="small" disabled={lock} onClick={() => save({ channels: data.channels.map((one, index) => index === at - 1 ? key : index === at ? data.channels[at - 1]! : one) })}>{t("panelsB.memory.trySooner")}</Button>}
          <Switch label={label} on={at >= 0} disabled={lock} onChange={(on) => save({ channels: on ? [...data.channels, key] : data.channels.filter((one) => one !== key) })} />
        </Row>; })}
        <Row title={t("panelsB.memory.callPhone")} sub={t("panelsB.memory.ownerAllow")}><Switch label={t("panelsB.memory.callPhone")} on={data.allowPhone} disabled={lock} onChange={(on) => save({ allowPhone: on })} /></Row>
        <Row title={t("panelsB.memory.quiet")} sub={quiet ? t("panelsB.memory.yourZone", { zone: data.timezone }) : t("panelsB.memory.off")}><Switch label={t("panelsB.memory.quiet")} on={quiet} disabled={lock} onChange={(on) => save(on ? { quietStart: 1320, quietEnd: 420, timezone: data.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone } : { quietEnd: data.quietStart })} /></Row>
        {quiet && <Row title={t("panelsB.memory.fromTo")}><Input type="time" aria-label={t("panelsB.memory.quietFrom")} defaultValue={clockOf(data.quietStart)} style={{ width: 112 }} onBlur={(event) => { const at = minutesOf(event.target.value); if (event.target.value && at !== data.quietStart && at !== data.quietEnd) save({ quietStart: at }); }} /><Input type="time" aria-label={t("panelsB.memory.quietUntil")} defaultValue={clockOf(data.quietEnd)} style={{ width: 112 }} onBlur={(event) => { const at = minutesOf(event.target.value); if (event.target.value && at !== data.quietEnd && at !== data.quietStart) save({ quietEnd: at }); }} /></Row>}
        {quiet && <Row title={t("panelsB.memory.urgent")}><Switch label={t("panelsB.memory.urgent")} on={data.allowUrgentDuringQuiet} disabled={lock} onChange={(on) => save({ allowUrgentDuringQuiet: on })} /></Row>}
        <Row title={t("panelsB.memory.zone")}><Input aria-label={t("panelsB.memory.zone")} defaultValue={data.timezone} key={data.timezone} style={{ width: 190 }} onBlur={(event) => { const zone = event.target.value.trim(); if (zone && zone !== data.timezone) save({ timezone: zone }); }} /></Row>
        <Row title={t("panelsB.memory.daily")}><Input type="number" min={1} max={100} aria-label={t("panelsB.memory.perDay")} defaultValue={data.dailyLimit} key={data.dailyLimit} style={{ width: 90 }} onBlur={(event) => { const next = Math.min(100, Math.max(1, Math.round(Number(event.target.value)))); if (Number.isFinite(next) && next !== data.dailyLimit) save({ dailyLimit: next }); }} /></Row>
      </Rows>
      {failed && <Note tone="bad">{t("panelsB.memory.notSaved", { reason: failed })}</Note>}
    </div>
  );
}
