"use client";

// Shared notes: short facts everyone in a Space may rely on, such as which website is the official one.
// Admins write them, others suggest them through a bot they own. A note never gives anyone access.

import { t as st } from "@/lib/i18n/screens/people";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import type { SpaceCoordinationDraftV2, SpaceCoordinationEntryV2, SpaceCoordinationPublicationProposal, SpaceCoordinationUseRequest } from "@naelao/agent-sdk";
import {
  amendSpaceCoordination, getSpaceCoordinationPolicy, getSpaceCoordinationSingletonPolicy, listProjectCoordinationProposals, listSpaceCoordination, listSpaceCoordinationAuditHistory, listSpaceCoordinationPolicyHistory,
  listSpaceCoordinationProposalQueue, listSpaceCoordinationSingletonPolicyHistory, listSpaceCoordinationUseRequests, previewSpaceCoordination, publishSpaceCoordination, requestSpaceCoordinationCollaboration, resolveSpaceCoordinationRequest,
  reviewSpaceCoordinationProposal, revokeSpaceCoordination, submitProjectCoordinationProposal, updateSpaceCoordinationPolicy, updateSpaceCoordinationSingletonPolicy, withdrawProjectCoordinationProposal,
} from "@/lib/api";
import { Button, Dialog, Empty, Failed, Field, Input, Loading, Menu, More, Pill, Row, Rows, Select, Switch, TextArea, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { ago, shortDate } from "../work/format";
import { Problem, errorText, useAct, useNames, type Scope } from "./parts";
import { isNoteKey, noteKey, plainName } from "./words";

const forWhom = (audience: SpaceCoordinationDraftV2["audience"]) => audience === "space_members" ? st("people.note.everyoneSees") : st("people.note.adminsSee");
const EVENTS = { published: ["people.note.published", "people.note.publishedSystem"], amended: ["people.note.amended", "people.note.amendedSystem"], revoked: ["people.note.revoked", "people.note.revokedSystem"], source_retired: ["people.note.retired", "people.note.retiredSystem"] } as const;
const untilOf = (day: string) => day ? `${day}T23:59:59.999Z` : null;

/** Reads page after page, up to a sane end. */
async function all<P extends { next_after: string | null }, T>(read: (after?: string) => Promise<P>, items: (page: P) => T[]): Promise<T[]> {
  const found: T[] = [];
  let after: string | undefined;
  for (let page = 0; page < 10; page++) { const next = await read(after); found.push(...items(next)); if (!next.next_after) break; after = next.next_after; }
  return found;
}

export function Notes({ spaceId, session, manage }: Scope & { manage: boolean }) {
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const { bots } = useShell();
  const { person } = useNames({ spaceId, session });
  const mine = bots.filter((bot) => bot.created_by === session.endUserId && bot.status !== "archived");
  const list = useLoad(async () => {
    const [notes, asked] = await Promise.all([all((after) => listSpaceCoordination(spaceId, session, after), (page) => page.entries), all((after) => listSpaceCoordinationUseRequests(spaceId, session, after), (page) => page.requests).catch(() => [] as SpaceCoordinationUseRequest[])]);
    return { notes: notes.map((note) => note.status === "active" && note.expires_at && Date.parse(note.expires_at) <= Date.now() ? { ...note, status: "expired" as const } : note), asked };
  }, [spaceId]);
  const ideas = useLoad<SpaceCoordinationPublicationProposal[]>(async () => manage ? all((after) => listSpaceCoordinationProposalQueue(spaceId, session, after), (page) => page.proposals)
    : (await Promise.all(mine.map((bot) => listProjectCoordinationProposals(spaceId, bot.id, session).then((page) => page.proposals).catch(() => [])))).flat(), [spaceId, manage, mine.length]);
  const rules = useLoad(async () => { if (!manage) return null; const [policy, single] = await Promise.all([getSpaceCoordinationPolicy(spaceId, session), getSpaceCoordinationSingletonPolicy(spaceId, session)]); return { policy, single }; }, [spaceId, manage]);
  const [editing, setEditing] = React.useState<SpaceCoordinationEntryV2 | "new" | null>(null), [history, setHistory] = React.useState<{ title: string; lines: string[] } | null>(null);

  if (list.error) return <Failed onRetry={() => void list.reload()}>{st("people.note.failed")}</Failed>;
  if (!list.data) return <Loading />;
  const { notes, asked } = list.data, shown = notes.filter((note) => note.status === "active" || (manage && note.status === "expired")), single = rules.data?.single, policy = rules.data?.policy;
  const again = async () => { await Promise.all([list.reload(), rules.reload(), ideas.reload()]); };
  const who = (id: string | undefined) => id ? person(id) : st("people.note.anAdmin");
  const showHistory = (title: string, read: () => Promise<string[]>) => void act("history", async () => { const lines = await read(); setHistory({ title, lines }); });
  const noteHistory = (note: SpaceCoordinationEntryV2) => showHistory(note.label, async () => (await all((after) => listSpaceCoordinationAuditHistory(spaceId, session, note.entry_id, after), (page) => page.events))
    .map((event) => st(EVENTS[event.action][event.actor_role === "system" ? 1 : 0], { date: shortDate(event.created_at), who: event.actor_role === "system" ? "" : who(event.actor_id), audience: `${forWhom(event.audience_after)}${event.expires_at_after ? `, ${st("people.note.untilDate", { date: shortDate(event.expires_at_after) })}` : ""}` })));
  const onlyOne = (note: SpaceCoordinationEntryV2, on: boolean) => single && act("rule", async () => { const keys = single.singleton_capability_keys.filter((key) => key !== note.capability_key); await updateSpaceCoordinationSingletonPolicy(spaceId, session, on ? [...keys, note.capability_key] : keys, single.revision, true); await rules.reload(); }, on ? st("people.note.onlyOneOn") : st("people.note.onlyOneOff"));
  const takeDown = (note: SpaceCoordinationEntryV2) => confirm({ title: st("people.note.takeDownTitle", { label: note.label }), text: st("people.note.takeDownText"), yes: st("people.note.takeDown"), red: true, run: async () => { try { await revokeSpaceCoordination(spaceId, session, note.entry_id, note.version); } catch (cause) { throw new Error(errorText(cause)); } finally { await again(); } say(t("t.takenDown")); } });
  const askAbout = (note: SpaceCoordinationEntryV2) => confirm({ title: st("people.note.askTitle", { label: note.label }), text: st("people.note.askText"), yes: st("people.note.ask"), run: async () => { try { await requestSpaceCoordinationCollaboration(spaceId, session, note.entry_id, true); } catch (cause) { throw new Error(errorText(cause)); } await list.reload(); say(t("t.asked")); } });
  const review = (idea: SpaceCoordinationPublicationProposal, action: "approve" | "reject") => act(idea.proposal_id + action, async () => { try { await reviewSpaceCoordinationProposal(spaceId, session, idea.proposal_id, idea.revision, action, action === "approve" ? idea.draft : undefined); } finally { await again(); } }, action === "approve" ? st("people.note.publishedToast") : st("people.note.turnedDown"));
  const waiting = ideas.data?.filter((idea) => idea.status === "pending") ?? [], botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? st("people.aBot");
  const questions = asked.filter((item) => item.status === "pending" || !manage), noteOf = (item: SpaceCoordinationUseRequest) => item.entry_label ?? notes.find((note) => note.entry_id === item.entry_id)?.label ?? st("people.note.aNote");

  return (
    <div className="n-stack">
      <div className="n-line"><p className="n-lead" style={{ flex: "1 1 260px" }}>{st("people.note.intro")}</p>
        {manage || mine.length ? <Button tone="dark" icon="plus" onClick={() => setEditing("new")}>{manage ? st("people.note.new") : st("people.note.suggest")}</Button> : null}</div>
      <Problem>{error}</Problem>
      {waiting.length ? <Rows label={manage ? st("people.note.suggestedNotes") : st("people.note.yourSuggestions")}>{waiting.map((idea) => <Row key={idea.proposal_id} title={idea.draft.label} sub={[idea.draft.description, idea.requester_id ? st("people.note.fromBy", { bot: botName(idea.project_id), who: who(idea.requester_id) }) : st("people.note.from", { bot: botName(idea.project_id) }), forWhom(idea.draft.audience), idea.draft.expires_at ? st("people.note.untilSentence", { date: shortDate(idea.draft.expires_at) }) : ""].filter(Boolean).join(". ")}>
        {manage ? <><Button size="small" busy={busy === `${idea.proposal_id}reject`} onClick={() => void review(idea, "reject")}>{st("people.no")}</Button><Button size="small" tone="dark" busy={busy === `${idea.proposal_id}approve`} onClick={() => void review(idea, "approve")}>{st("people.publish")}</Button></>
          : <Button size="small" busy={busy === idea.proposal_id} onClick={() => void act(idea.proposal_id, async () => { try { await withdrawProjectCoordinationProposal(spaceId, idea.project_id, session, idea.proposal_id, idea.revision); } finally { await ideas.reload(); } }, st("people.note.takenBack"))}>{st("people.note.takeBack")}</Button>}</Row>)}</Rows> : null}
      {questions.length ? <Rows label={manage ? st("people.note.peopleAsked") : st("people.note.youAsked")}>{questions.map((item) => <Row key={item.request_id} title={noteOf(item)} sub={manage ? `${who(item.requester_id)}, ${ago(item.created_at)}` : item.status === "pending" ? st("people.note.waiting") : item.resolution === "contacted" ? st("people.note.gotInTouch") : st("people.note.notNow")}>
        {manage ? (["unavailable", "contacted"] as const).map((answer) => <Button key={answer} size="small" tone={answer === "contacted" ? "line" : "quiet"} busy={busy === item.request_id + answer} onClick={() => void act(item.request_id + answer, async () => { try { await resolveSpaceCoordinationRequest(spaceId, session, item.request_id, item.revision, answer); } finally { await list.reload(); } }, st("people.note.answered"))}>{answer === "contacted" ? st("people.note.iGotInTouch") : st("people.note.notAvailable")}</Button>) : null}</Row>)}</Rows> : null}
      {shown.length ? <Rows>{shown.map((note) => {
        const alone = single?.singleton_capability_keys.includes(note.capability_key) ?? false, open = asked.some((item) => item.entry_id === note.entry_id && item.status === "pending");
        return (
          <Row key={note.entry_id} title={note.label} sub={<>{note.description ? <>{note.description}<br /></> : null}{[manage ? forWhom(note.audience) : null, note.expires_at ? st("people.note.untilDate", { date: shortDate(note.expires_at) }) : null, st("people.note.checked", { when: ago(note.last_confirmed_at) }), manage && note.approved_by ? st("people.note.by", { who: who(note.approved_by) }) : null].filter(Boolean).join(", ")}</>}>
            {note.status === "expired" ? <Pill tone="orange">{st("people.note.outOfDate")}</Pill> : null}
            {manage ? <Menu label={st("people.note.moreFor", { label: note.label })} items={[
              { label: note.status === "expired" ? st("people.note.renew") : st("people.note.edit"), icon: "edit", onSelect: () => setEditing(note) },
              single && { label: alone ? st("people.note.allowMore") : st("people.note.allowOne"), icon: "lock", onSelect: () => void onlyOne(note, !alone) },
              { label: st("people.note.whatChanged"), icon: "clock", onSelect: () => noteHistory(note) }, { label: st("people.note.takeDown"), icon: "trash", bad: true, onSelect: () => takeDown(note) },
            ]} /> : open ? <span className="n-grey n-small">{st("people.note.asked")}</span> : <Button size="small" onClick={() => askAbout(note)}>{st("people.note.askAbout")}</Button>}</Row>);
      })}</Rows> : <Empty title={st("people.note.none")}><span>{manage ? st("people.note.noneManage") : st("people.note.noneMember")}</span></Empty>}
      {policy && single ? <More title={st("people.note.rules")}>
        <Rows><Row title={st("people.note.forEveryone")} sub={policy.member_facts_enabled && policy.active_member_facts ? st("people.note.turnOffFirst") : st("people.note.offAdmins")}><Switch label={st("people.note.forEveryone")} on={policy.member_facts_enabled} disabled={busy === "rule" || (policy.member_facts_enabled && policy.active_member_facts > 0)} onChange={(on) => void act("rule", async () => { try { await updateSpaceCoordinationPolicy(spaceId, session, on, policy.revision, true); } finally { await rules.reload(); } }, on ? st("people.note.nowEveryone") : st("people.note.nowAdmins"))} /></Row>
          {single.singleton_capability_keys.map((key) => <Row key={key} title={notes.find((note) => note.capability_key === key && note.status === "active")?.label ?? plainName(key)} sub={st("people.note.oneKind")}><Button size="small" busy={busy === key} onClick={() => void act(key, async () => { try { await updateSpaceCoordinationSingletonPolicy(spaceId, session, single.singleton_capability_keys.filter((item) => item !== key), single.revision, true); } finally { await rules.reload(); } }, st("people.note.ruleRemoved"))}>{st("people.note.removeRule")}</Button></Row>)}</Rows>
        <div><Button size="small" tone="soft" busy={busy === "history"} onClick={() => showHistory(st("people.note.ruleChanges"), async () => {
          const [first, second] = await Promise.all([all((after) => listSpaceCoordinationPolicyHistory(spaceId, session, after), (page) => page.events), all((after) => listSpaceCoordinationSingletonPolicyHistory(spaceId, session, after), (page) => page.events)]);
          return [...first.map((event) => ({ at: event.created_at, line: st(event.member_facts_enabled ? "people.note.everyoneOn" : "people.note.everyoneOff", { date: shortDate(event.created_at), who: who(event.actor_id) }) })), ...second.map((event) => ({ at: event.created_at, line: st("people.note.onlyOneList", { date: shortDate(event.created_at), list: event.capability_keys.map(plainName).join(", ") || st("people.note.nothing"), who: who(event.actor_id) }) }))].sort((a, b) => b.at.localeCompare(a.at)).map((item) => item.line);
        })}>{st("people.note.whatChanged")}</Button></div></More> : null}
      {editing ? <NoteDialog spaceId={spaceId} session={session} note={editing === "new" ? null : editing} bots={manage ? null : mine} everyone={!manage || (policy?.member_facts_enabled ?? false)} onClose={() => setEditing(null)} onDone={async () => { setEditing(null); await again(); }} /> : null}
      {history ? <Dialog title={history.title} onClose={() => setHistory(null)}>{history.lines.length ? <ul className="n-stack" style={{ gap: 8 }}>{history.lines.map((line, index) => <li key={index}>{line}</li>)}</ul> : <p className="n-grey">{st("people.note.noChanges")}</p>}<div className="n-dialog-end"><Button size="big" tone="dark" onClick={() => setHistory(null)}>{st("people.close")}</Button></div></Dialog> : null}
    </div>
  );
}

function NoteDialog({ spaceId, session, note, bots, everyone, onClose, onDone }: Scope & { note: SpaceCoordinationEntryV2 | null; bots: ReadonlyArray<{ id: string; name: string }> | null; everyone: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [label, setLabel] = React.useState(note?.label ?? ""), [text, setText] = React.useState(note?.description ?? ""), [day, setDay] = React.useState(note?.expires_at?.slice(0, 10) ?? "");
  const [audience, setAudience] = React.useState<SpaceCoordinationDraftV2["audience"]>(note?.audience ?? (everyone ? "space_members" : "space_admins")), [key, setKey] = React.useState(note?.capability_key ?? ""), [bot, setBot] = React.useState(bots?.[0]?.id ?? "");
  // One id per exact suggestion, so sending it twice makes one.
  const sent = React.useRef({ words: "", id: "" });
  const kind = key.trim() || noteKey(label);
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const draft: SpaceCoordinationDraftV2 = { schema_version: 2, capability_key: kind, label: label.trim(), ...(text.trim() ? { description: text.trim() } : {}), audience, expires_at: untilOf(day) };
    void act("save", async () => {
      if (bots) {
        const words = JSON.stringify([bot, draft]);
        if (sent.current.words !== words) sent.current = { words, id: crypto.randomUUID() };
        await submitProjectCoordinationProposal(spaceId, bot, session, sent.current.id, draft);
      } else {
        const checked = (await previewSpaceCoordination(spaceId, session, draft)).draft;
        if (note) await amendSpaceCoordination(spaceId, session, note.entry_id, note.version, checked, true); else await publishSpaceCoordination(spaceId, session, checked, true);
      }
      await onDone();
    }, bots ? st("people.note.sentToAdmins") : note ? st("people.note.changed") : st("people.note.publishedToast"));
  };
  return (
    <Dialog title={bots ? st("people.note.suggest") : note ? st("people.note.editTitle") : st("people.note.new")} onClose={onClose}>
      <form onSubmit={save} className="n-stack">
        {bots && bots.length > 1 ? <Field label={st("people.note.workOf")}><Select value={bot} onChange={(event) => setBot(event.target.value)}>{bots.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field> : null}
        <Field label={st("people.note.fact")}><Input required maxLength={120} placeholder={st("people.note.factPlaceholder")} value={label} onChange={(event) => setLabel(event.target.value)} /></Field>
        <Field label={st("people.note.more")}><TextArea rows={3} maxLength={500} value={text} onChange={(event) => setText(event.target.value)} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
          <Field label={st("people.note.whoSees")}><Select value={audience} onChange={(event) => setAudience(event.target.value as typeof audience)}>{everyone || audience === "space_members" ? <option value="space_members">{st("people.note.everyoneHere")}</option> : null}<option value="space_admins">{st("people.note.onlyAdmins")}</option></Select></Field>
          <Field label={st("people.note.ends")}><Input type="date" value={day} onChange={(event) => setDay(event.target.value)} /></Field>
        </div>
        <More title={st("people.note.forBots")}><Field label={st("people.note.kind")} hint={st("people.note.kindHint")}><Input maxLength={96} placeholder={kind} value={key} onChange={(event) => setKey(event.target.value.toLowerCase())} /></Field></More>
        {key && !isNoteKey(key.trim()) ? <Problem>{st("people.note.kindBad")}</Problem> : null}
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("people.notNow")}</Button><Button type="submit" size="big" tone="dark" busy={busy === "save"} disabled={!label.trim() || !isNoteKey(kind) || (Boolean(bots) && !bot)}>{bots ? st("people.note.sendToAdmins") : note ? st("people.save") : st("people.publish")}</Button></div>
      </form>
    </Dialog>
  );
}
