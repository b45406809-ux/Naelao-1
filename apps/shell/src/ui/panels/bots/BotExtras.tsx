"use client";

// The rarely used parts of a bot's settings: departments, decisions waiting for an OK, and facts it may share with the Space.

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import {
  associateProjectDepartment, createDepartment, detachProjectDepartment, listDepartments, listProjectCoordinationProposals, listProjectDepartments, listProjectJournalDecisions,
  reviewProjectJournalDecision, submitProjectCoordinationProposal, withdrawProjectCoordinationProposal, type ProjectJournalDecision,
} from "@/lib/api";
import { ApiError } from "@/lib/request";
import { Button, Failed, Field, Input, Loading, Note, Row, Rows, Select, TextArea, plainError, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "./parts";
import { factKey, sameTopic } from "./logic";

type BotScope = Scope & { botId: string };

export function Departments({ spaceId, session, botId }: BotScope) {
  const { data, error, reload } = useLoad(async () => {
    const [linked, all] = await Promise.all([listProjectDepartments(spaceId, botId, session), listDepartments(spaceId, session)]);
    return { linked, free: all.filter((item) => item.depth === 1 && item.parent_id === spaceId && item.status === "active" && !linked.some((one) => one.id === item.id)) };
  }, [spaceId, botId]);
  const { busy, error: failed, act } = useAct();
  const [pick, setPick] = React.useState("");
  const [name, setName] = React.useState("");
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={1} />;
  const add = (event: React.FormEvent) => {
    event.preventDefault();
    void act("add", async () => {
      const id = pick === "new" ? (await createDepartment(spaceId, name.trim(), session)).id : pick;
      try { await associateProjectDepartment(spaceId, botId, id, session); } finally { setPick(""); setName(""); await reload(); }
    }, st("bots.added"));
  };
  return (
    <div className="n-stack">
      {data.linked.length === 0 ? <p className="n-lead">{st("bots.dep.none")}</p>
        : <Rows>{data.linked.map((item) => <Row key={item.id} title={item.name} sub={item.is_primary ? st("bots.dep.main") : undefined}>
          {!item.is_primary && <Button size="small" busy={busy === item.id} onClick={() => void act(item.id, async () => { await detachProjectDepartment(spaceId, botId, item.id, session); await reload(); }, st("bots.removed"))}>{st("bots.remove")}</Button>}
        </Row>)}</Rows>}
      <form className="n-line" onSubmit={add}>
        <Select value={pick} onChange={(event) => setPick(event.target.value)} aria-label={st("bots.dep.label")} style={{ flex: "1 1 160px", width: "auto" }}>
          <option value="">{st("bots.dep.addTo")}</option>
          {data.free.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          <option value="new">{st("bots.dep.new")}</option>
        </Select>
        {pick === "new" && <Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder={st("bots.name")} aria-label={st("bots.dep.newName")} style={{ flex: "1 1 160px", width: "auto" }} />}
        <Button type="submit" tone="line" busy={busy === "add"} disabled={!pick || (pick === "new" && !name.trim())}>{st("bots.add")}</Button>
      </form>
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

function decisionError(cause: unknown): string {
  const code = cause instanceof ApiError ? cause.errorCode ?? "" : "";
  if (code.includes("workspace_revision_stale")) return st("bots.dec.stale");
  if (code.includes("workspace_revision_unavailable")) return st("bots.dec.unavailable");
  if (code.includes("requires_explicit_supersession")) return st("bots.dec.supersede");
  if (code.includes("conflict")) return st("bots.dec.conflict");
  return plainError(cause, st("bots.dec.failed"));
}

export function Decisions({ spaceId, session, botId }: BotScope) {
  const { data, error, reload } = useLoad(() => listProjectJournalDecisions(spaceId, botId, session), [spaceId, botId]);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={1} />;
  const waiting = data.decisions.filter((item) => item.status === "proposed"), active = data.decisions.filter((item) => item.status === "active");
  if (!waiting.length && !active.length && !data.legacy_active_decisions.length) return <p className="n-lead">{st("bots.dec.empty")}</p>;
  return (
    <div className="n-stack">
      {waiting.map((item) => <Decision key={`${item.id}:${item.revision}`} spaceId={spaceId} session={session} botId={botId} item={item} rivals={sameTopic(active, item)} mayDecide={data.can_review} reload={reload} />)}
      {waiting.length > 0 && !data.can_review && <Note>{st("bots.dec.who")}</Note>}
      {active.length > 0 && <Rows label={st("bots.dec.decided")}>{active.map((item) => <Row key={item.id} title={item.proposal} sub={item.workspaceStatus === "stale" ? st("bots.dec.stale.s") : item.topicKey} />)}</Rows>}
      {data.legacy_active_decisions.length > 0 && <Rows label={st("bots.dec.old")}>{data.legacy_active_decisions.map((text, index) => <Row key={index} title={text} />)}</Rows>}
    </div>
  );
}

function Decision({ spaceId, session, botId, item, rivals, mayDecide, reload }: BotScope & { item: ProjectJournalDecision; rivals: ProjectJournalDecision[]; mayDecide: boolean; reload: () => Promise<void> }) {
  const { say } = useFeedback();
  const [note, setNote] = React.useState("");
  const [replaces, setReplaces] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [error, setError] = React.useState("");
  const blocked = item.workspaceStatus === "stale" || item.workspaceStatus === "unavailable";
  const decide = async (outcome: "approve" | "reject") => {
    setBusy(outcome); setError("");
    try {
      await reviewProjectJournalDecision(spaceId, botId, item.id, session, { expectedRevision: item.revision, outcome, ...(note.trim() ? { reviewNote: note.trim() } : {}), ...(outcome === "approve" && replaces ? { supersedes: replaces } : {}) });
      say(outcome === "approve" ? t("t.decided") : t("t.turnedDown"));
      await reload();
    } catch (cause) { setError(decisionError(cause)); } finally { setBusy(""); }
  };
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      <div><strong>{item.proposal}</strong><p className="n-lead">{item.rationale}</p>{item.interfaces.length > 0 && <p className="n-small n-grey">{st("bots.dec.about", { list: item.interfaces.join(", ") })}</p>}</div>
      {blocked && <Note tone="warn">{item.workspaceStatus === "stale" ? st("bots.dec.blockStale") : st("bots.dec.blockUnavail")}</Note>}
      {mayDecide && <>
        {rivals.length > 0 && <Field label={st("bots.dec.replaces")}><Select value={replaces} onChange={(event) => setReplaces(event.target.value)}><option value="">{st("bots.chooseOne")}</option>{rivals.map((one) => <option key={one.id} value={one.id}>{one.proposal}</option>)}</Select></Field>}
        <Input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} placeholder={st("bots.dec.note")} aria-label={st("bots.note")} />
        <span className="n-line">
          <Button tone="dark" busy={busy === "approve"} disabled={Boolean(busy) || blocked || (rivals.length > 0 && !replaces)} onClick={() => void decide("approve")}>{st("bots.approve")}</Button>
          <Button tone="line" busy={busy === "reject"} disabled={Boolean(busy)} onClick={() => void decide("reject")}>{st("bots.no")}</Button>
        </span>
      </>}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

const FACT_STATE: Record<string, string> = { get pending() { return st("bots.fact.pending"); }, get approved() { return st("bots.shared"); }, get rejected() { return st("bots.turnedDown"); }, get withdrawn() { return st("bots.takenBack"); } };

export function SharedFacts({ spaceId, session, botId }: BotScope) {
  const { data, error, reload } = useLoad(() => listProjectCoordinationProposals(spaceId, botId, session), [spaceId, botId]);
  const { busy, error: failed, act } = useAct();
  const [label, setLabel] = React.useState("");
  const [about, setAbout] = React.useState("");
  const [audience, setAudience] = React.useState<"space_admins" | "space_members">("space_admins");
  const [until, setUntil] = React.useState("");
  const [open, setOpen] = React.useState(false);
  // The same words sent twice after a lost answer must stay one request.
  const sent = React.useRef<{ what: string; id: string } | null>(null);
  if (error) return <p className="n-lead">{st("bots.fact.who")}</p>;
  if (!data) return <Loading rows={1} />;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const draft = { schema_version: 2 as const, capability_key: factKey(label), label: label.trim(), ...(about.trim() ? { description: about.trim() } : {}), audience, expires_at: until ? `${until}T23:59:59.999Z` : null };
    const what = JSON.stringify(draft);
    if (sent.current?.what !== what) sent.current = { what, id: crypto.randomUUID() };
    const id = sent.current.id;
    void act("send", async () => { await submitProjectCoordinationProposal(spaceId, botId, session, id, draft); sent.current = null; setLabel(""); setAbout(""); setUntil(""); setOpen(false); await reload(); }, st("bots.fact.sent"));
  };
  return (
    <div className="n-stack">
      <p className="n-lead">{st("bots.fact.lead")}</p>
      {data.proposals.length > 0 && <Rows>{data.proposals.map((item) => <Row key={item.proposal_id} title={item.draft.label} sub={`${FACT_STATE[item.status] ?? item.status} · ${item.draft.audience === "space_members" ? st("bots.fact.everyone") : st("bots.fact.admins")}`}>
        {item.status === "pending" && <Button size="small" busy={busy === item.proposal_id} onClick={() => void act(item.proposal_id, async () => { await withdrawProjectCoordinationProposal(spaceId, botId, session, item.proposal_id, item.revision); await reload(); }, st("bots.takenBack"))}>{st("bots.takeBack")}</Button>}
      </Row>)}</Rows>}
      {open ? (
        <form className="n-stack" onSubmit={submit}>
          <Field label={st("bots.fact.the")}><Input value={label} maxLength={120} required onChange={(event) => setLabel(event.target.value)} placeholder={st("bots.fact.ph")} /></Field>
          <Field label={st("bots.fact.more")}><TextArea rows={2} value={about} maxLength={500} onChange={(event) => setAbout(event.target.value)} /></Field>
          <Field label={st("bots.fact.who2")}><Select value={audience} onChange={(event) => setAudience(event.target.value === "space_members" ? "space_members" : "space_admins")}><option value="space_admins">{st("bots.fact.spaceAdmins")}</option><option value="space_members">{st("bots.fact.spaceAll")}</option></Select></Field>
          <Field label={st("bots.fact.until")}><Input type="date" value={until} onChange={(event) => setUntil(event.target.value)} /></Field>
          <span className="n-line"><Button type="submit" tone="dark" busy={busy === "send"} disabled={!factKey(label)}>{st("bots.fact.send")}</Button><Button onClick={() => setOpen(false)}>{st("bots.cancel")}</Button></span>
        </form>
      ) : <span><Button tone="line" icon="plus" onClick={() => setOpen(true)}>{st("bots.fact.share")}</Button></span>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}
