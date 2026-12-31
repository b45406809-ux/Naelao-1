"use client";

// Shared notes: short facts everyone in a Space may rely on, such as which website is the official one.
// Admins write them, others suggest them through a bot they own. A note never gives anyone access.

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

const forWhom = (audience: SpaceCoordinationDraftV2["audience"]) => audience === "space_members" ? "Everyone here sees it" : "Only admins see it";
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

  if (list.error) return <Failed onRetry={() => void list.reload()}>The notes did not load.</Failed>;
  if (!list.data) return <Loading />;
  const { notes, asked } = list.data, shown = notes.filter((note) => note.status === "active" || (manage && note.status === "expired")), single = rules.data?.single, policy = rules.data?.policy;
  const again = async () => { await Promise.all([list.reload(), rules.reload(), ideas.reload()]); };
  const who = (id: string | undefined) => id ? person(id) : "an admin";
  const showHistory = (title: string, read: () => Promise<string[]>) => void act("history", async () => { const lines = await read(); setHistory({ title, lines }); });
  const noteHistory = (note: SpaceCoordinationEntryV2) => showHistory(note.label, async () => (await all((after) => listSpaceCoordinationAuditHistory(spaceId, session, note.entry_id, after), (page) => page.events))
    .map((event) => `${shortDate(event.created_at)}: ${{ published: "published", amended: "changed", revoked: "taken down", source_retired: "taken down with its bot" }[event.action]} ${event.actor_role === "system" ? "by Naelao" : `by ${who(event.actor_id)}`}. ${forWhom(event.audience_after)}${event.expires_at_after ? `, until ${shortDate(event.expires_at_after)}` : ""}.`));
  const onlyOne = (note: SpaceCoordinationEntryV2, on: boolean) => single && act("rule", async () => { const keys = single.singleton_capability_keys.filter((key) => key !== note.capability_key); await updateSpaceCoordinationSingletonPolicy(spaceId, session, on ? [...keys, note.capability_key] : keys, single.revision, true); await rules.reload(); }, on ? "Only one note of this kind now" : "More notes of this kind are fine now");
  const takeDown = (note: SpaceCoordinationEntryV2) => confirm({ title: `Take down "${note.label}"?`, text: "People and bots stop seeing it.", yes: "Take down", red: true, run: async () => { try { await revokeSpaceCoordination(spaceId, session, note.entry_id, note.version); } catch (cause) { throw new Error(errorText(cause)); } finally { await again(); } say(t("t.takenDown")); } });
  const askAbout = (note: SpaceCoordinationEntryV2) => confirm({ title: `Ask about "${note.label}"?`, text: "The admins see that you asked and can get in touch. It doesn't give you access to anything.", yes: "Ask", run: async () => { try { await requestSpaceCoordinationCollaboration(spaceId, session, note.entry_id, true); } catch (cause) { throw new Error(errorText(cause)); } await list.reload(); say(t("t.asked")); } });
  const review = (idea: SpaceCoordinationPublicationProposal, action: "approve" | "reject") => act(idea.proposal_id + action, async () => { try { await reviewSpaceCoordinationProposal(spaceId, session, idea.proposal_id, idea.revision, action, action === "approve" ? idea.draft : undefined); } finally { await again(); } }, action === "approve" ? "Published" : "Turned down");
  const waiting = ideas.data?.filter((idea) => idea.status === "pending") ?? [], botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? "A bot";
  const questions = asked.filter((item) => item.status === "pending" || !manage), noteOf = (item: SpaceCoordinationUseRequest) => item.entry_label ?? notes.find((note) => note.entry_id === item.entry_id)?.label ?? "A note";

  return (
    <div className="n-stack">
      <div className="n-line"><p className="n-lead" style={{ flex: "1 1 260px" }}>Short facts everyone can rely on, like which website is the official one. A note never gives anyone access.</p>
        {manage || mine.length ? <Button tone="dark" icon="plus" onClick={() => setEditing("new")}>{manage ? "New note" : "Suggest a note"}</Button> : null}</div>
      <Problem>{error}</Problem>
      {waiting.length ? <Rows label={manage ? "Suggested notes" : "Your suggestions"}>{waiting.map((idea) => <Row key={idea.proposal_id} title={idea.draft.label} sub={[idea.draft.description, `From ${botName(idea.project_id)}${idea.requester_id ? `, by ${who(idea.requester_id)}` : ""}`, forWhom(idea.draft.audience), idea.draft.expires_at ? `Until ${shortDate(idea.draft.expires_at)}` : ""].filter(Boolean).join(". ")}>
        {manage ? <><Button size="small" busy={busy === `${idea.proposal_id}reject`} onClick={() => void review(idea, "reject")}>No</Button><Button size="small" tone="dark" busy={busy === `${idea.proposal_id}approve`} onClick={() => void review(idea, "approve")}>Publish</Button></>
          : <Button size="small" busy={busy === idea.proposal_id} onClick={() => void act(idea.proposal_id, async () => { try { await withdrawProjectCoordinationProposal(spaceId, idea.project_id, session, idea.proposal_id, idea.revision); } finally { await ideas.reload(); } }, "Taken back")}>Take back</Button>}</Row>)}</Rows> : null}
      {questions.length ? <Rows label={manage ? "People who asked" : "You asked about"}>{questions.map((item) => <Row key={item.request_id} title={noteOf(item)} sub={manage ? `${who(item.requester_id)}, ${ago(item.created_at)}` : item.status === "pending" ? "Waiting for an answer" : item.resolution === "contacted" ? "They got in touch with you" : "Not available right now"}>
        {manage ? (["unavailable", "contacted"] as const).map((answer) => <Button key={answer} size="small" tone={answer === "contacted" ? "line" : "quiet"} busy={busy === item.request_id + answer} onClick={() => void act(item.request_id + answer, async () => { try { await resolveSpaceCoordinationRequest(spaceId, session, item.request_id, item.revision, answer); } finally { await list.reload(); } }, "Answered")}>{answer === "contacted" ? "I got in touch" : "Not available"}</Button>) : null}</Row>)}</Rows> : null}
      {shown.length ? <Rows>{shown.map((note) => {
        const alone = single?.singleton_capability_keys.includes(note.capability_key) ?? false, open = asked.some((item) => item.entry_id === note.entry_id && item.status === "pending");
        return (
          <Row key={note.entry_id} title={note.label} sub={<>{note.description ? <>{note.description}<br /></> : null}{[manage ? forWhom(note.audience) : null, note.expires_at ? `until ${shortDate(note.expires_at)}` : null, `checked ${ago(note.last_confirmed_at)}`, manage && note.approved_by ? `by ${who(note.approved_by)}` : null].filter(Boolean).join(", ")}</>}>
            {note.status === "expired" ? <Pill tone="orange">Out of date</Pill> : null}
            {manage ? <Menu label={`More for ${note.label}`} items={[
              { label: note.status === "expired" ? "Renew or edit" : "Edit", icon: "edit", onSelect: () => setEditing(note) },
              single && { label: alone ? "Allow more of this kind" : "Allow only one of this kind", icon: "lock", onSelect: () => void onlyOne(note, !alone) },
              { label: "What changed", icon: "clock", onSelect: () => noteHistory(note) }, { label: "Take down", icon: "trash", bad: true, onSelect: () => takeDown(note) },
            ]} /> : open ? <span className="n-grey n-small">Asked</span> : <Button size="small" onClick={() => askAbout(note)}>Ask about it</Button>}</Row>);
      })}</Rows> : <Empty title="No notes yet"><span>{manage ? "Write down what bots and people should agree on." : "Notes from your admins show up here."}</span></Empty>}
      {policy && single ? <More title="Note rules">
        <Rows><Row title="Notes for everyone" sub={policy.member_facts_enabled && policy.active_member_facts ? "To turn this off, first take down the notes everyone can see" : "When off, only admins see notes"}><Switch label="Notes for everyone" on={policy.member_facts_enabled} disabled={busy === "rule" || (policy.member_facts_enabled && policy.active_member_facts > 0)} onChange={(on) => void act("rule", async () => { try { await updateSpaceCoordinationPolicy(spaceId, session, on, policy.revision, true); } finally { await rules.reload(); } }, on ? "Notes can be for everyone now" : "Notes are for admins only now")} /></Row>
          {single.singleton_capability_keys.map((key) => <Row key={key} title={notes.find((note) => note.capability_key === key && note.status === "active")?.label ?? plainName(key)} sub="Only one note of this kind"><Button size="small" busy={busy === key} onClick={() => void act(key, async () => { try { await updateSpaceCoordinationSingletonPolicy(spaceId, session, single.singleton_capability_keys.filter((item) => item !== key), single.revision, true); } finally { await rules.reload(); } }, "Rule removed")}>Remove rule</Button></Row>)}</Rows>
        <div><Button size="small" tone="soft" busy={busy === "history"} onClick={() => showHistory("Changes to the rules", async () => {
          const [first, second] = await Promise.all([all((after) => listSpaceCoordinationPolicyHistory(spaceId, session, after), (page) => page.events), all((after) => listSpaceCoordinationSingletonPolicyHistory(spaceId, session, after), (page) => page.events)]);
          return [...first.map((event) => ({ at: event.created_at, text: `notes for everyone turned ${event.member_facts_enabled ? "on" : "off"} by ${who(event.actor_id)}` })), ...second.map((event) => ({ at: event.created_at, text: `only one allowed: ${event.capability_keys.map(plainName).join(", ") || "nothing"}, by ${who(event.actor_id)}` }))].sort((a, b) => b.at.localeCompare(a.at)).map((line) => `${shortDate(line.at)}: ${line.text}.`);
        })}>What changed</Button></div></More> : null}
      {editing ? <NoteDialog spaceId={spaceId} session={session} note={editing === "new" ? null : editing} bots={manage ? null : mine} everyone={!manage || (policy?.member_facts_enabled ?? false)} onClose={() => setEditing(null)} onDone={async () => { setEditing(null); await again(); }} /> : null}
      {history ? <Dialog title={history.title} onClose={() => setHistory(null)}>{history.lines.length ? <ul className="n-stack" style={{ gap: 8 }}>{history.lines.map((line, index) => <li key={index}>{line}</li>)}</ul> : <p className="n-grey">Nothing has changed yet.</p>}<div className="n-dialog-end"><Button size="big" tone="dark" onClick={() => setHistory(null)}>Close</Button></div></Dialog> : null}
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
    }, bots ? "Sent to the admins" : note ? "Changed" : "Published");
  };
  return (
    <Dialog title={bots ? "Suggest a note" : note ? "Edit note" : "New note"} onClose={onClose}>
      <form onSubmit={save} className="n-stack">
        {bots && bots.length > 1 ? <Field label="It is about the work of"><Select value={bot} onChange={(event) => setBot(event.target.value)}>{bots.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field> : null}
        <Field label="The fact"><Input required maxLength={120} placeholder="Our official website is brightline.example" value={label} onChange={(event) => setLabel(event.target.value)} /></Field>
        <Field label="More about it, if needed"><TextArea rows={3} maxLength={500} value={text} onChange={(event) => setText(event.target.value)} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
          <Field label="Who sees it"><Select value={audience} onChange={(event) => setAudience(event.target.value as typeof audience)}>{everyone || audience === "space_members" ? <option value="space_members">Everyone here</option> : null}<option value="space_admins">Only admins</option></Select></Field>
          <Field label="Until, if it ends"><Input type="date" value={day} onChange={(event) => setDay(event.target.value)} /></Field>
        </div>
        <More title="For bots"><Field label="Kind of note" hint="Bots compare notes by this short name. Notes about the same thing share it."><Input maxLength={96} placeholder={kind} value={key} onChange={(event) => setKey(event.target.value.toLowerCase())} /></Field></More>
        {key && !isNoteKey(key.trim()) ? <Problem>The kind starts with a letter and has only small letters, numbers, dots, dashes and underscores.</Problem> : null}
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button type="submit" size="big" tone="dark" busy={busy === "save"} disabled={!label.trim() || !isNoteKey(kind) || (Boolean(bots) && !bot)}>{bots ? "Send to admins" : note ? "Save" : "Publish"}</Button></div>
      </form>
    </Dialog>
  );
}
