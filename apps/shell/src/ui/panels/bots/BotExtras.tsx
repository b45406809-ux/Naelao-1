"use client";

// The rarely used parts of a bot's settings: departments, decisions waiting for an OK, and facts it may share with the Space.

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
    }, "Added");
  };
  return (
    <div className="n-stack">
      {data.linked.length === 0 ? <p className="n-lead">Not in a department. Departments split a big Space into parts.</p>
        : <Rows>{data.linked.map((item) => <Row key={item.id} title={item.name} sub={item.is_primary ? "Main department" : undefined}>
          {!item.is_primary && <Button size="small" busy={busy === item.id} onClick={() => void act(item.id, async () => { await detachProjectDepartment(spaceId, botId, item.id, session); await reload(); }, "Removed")}>Remove</Button>}
        </Row>)}</Rows>}
      <form className="n-line" onSubmit={add}>
        <Select value={pick} onChange={(event) => setPick(event.target.value)} aria-label="Department" style={{ flex: "1 1 160px", width: "auto" }}>
          <option value="">Add to a department</option>
          {data.free.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          <option value="new">New department</option>
        </Select>
        {pick === "new" && <Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="Name" aria-label="Name of the new department" style={{ flex: "1 1 160px", width: "auto" }} />}
        <Button type="submit" tone="line" busy={busy === "add"} disabled={!pick || (pick === "new" && !name.trim())}>Add</Button>
      </form>
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

function decisionError(cause: unknown): string {
  const code = cause instanceof ApiError ? cause.errorCode ?? "" : "";
  if (code.includes("workspace_revision_stale")) return "The bot's files changed since it proposed this, so it can't be approved. You can still say no.";
  if (code.includes("workspace_revision_unavailable")) return "We could not check the bot's files, so this was not approved. Try again later.";
  if (code.includes("requires_explicit_supersession")) return "There is already a decision about this. Choose the one this replaces.";
  if (code.includes("conflict")) return "This changed while you were looking. Check it again before you decide.";
  return plainError(cause, "Your answer was not saved. Try again.");
}

export function Decisions({ spaceId, session, botId }: BotScope) {
  const { data, error, reload } = useLoad(() => listProjectJournalDecisions(spaceId, botId, session), [spaceId, botId]);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={1} />;
  const waiting = data.decisions.filter((item) => item.status === "proposed"), active = data.decisions.filter((item) => item.status === "active");
  if (!waiting.length && !active.length && !data.legacy_active_decisions.length) return <p className="n-lead">When the bot wants to settle how something is done, it asks here.</p>;
  return (
    <div className="n-stack">
      {waiting.map((item) => <Decision key={`${item.id}:${item.revision}`} spaceId={spaceId} session={session} botId={botId} item={item} rivals={sameTopic(active, item)} mayDecide={data.can_review} reload={reload} />)}
      {waiting.length > 0 && !data.can_review && <Note>Only the bot&apos;s owner or a Space admin can decide.</Note>}
      {active.length > 0 && <Rows label="Decided">{active.map((item) => <Row key={item.id} title={item.proposal} sub={item.workspaceStatus === "stale" ? "Files changed since, worth another look" : item.topicKey} />)}</Rows>}
      {data.legacy_active_decisions.length > 0 && <Rows label="Older notes, never checked">{data.legacy_active_decisions.map((text, index) => <Row key={index} title={text} />)}</Rows>}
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
      <div><strong>{item.proposal}</strong><p className="n-lead">{item.rationale}</p>{item.interfaces.length > 0 && <p className="n-small n-grey">About {item.interfaces.join(", ")}</p>}</div>
      {blocked && <Note tone="warn">{item.workspaceStatus === "stale" ? "The bot's files changed since it proposed this. You can only say no." : "We can't check the bot's files right now. You can only say no."}</Note>}
      {mayDecide && <>
        {rivals.length > 0 && <Field label="Which decision does it replace?"><Select value={replaces} onChange={(event) => setReplaces(event.target.value)}><option value="">Choose one</option>{rivals.map((one) => <option key={one.id} value={one.id}>{one.proposal}</option>)}</Select></Field>}
        <Input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} placeholder="Add a note, if you like" aria-label="Note" />
        <span className="n-line">
          <Button tone="dark" busy={busy === "approve"} disabled={Boolean(busy) || blocked || (rivals.length > 0 && !replaces)} onClick={() => void decide("approve")}>Approve</Button>
          <Button tone="line" busy={busy === "reject"} disabled={Boolean(busy)} onClick={() => void decide("reject")}>No</Button>
        </span>
      </>}
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

const FACT_STATE: Record<string, string> = { pending: "Waiting for an admin", approved: "Shared", rejected: "Turned down", withdrawn: "Taken back" };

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
  if (error) return <p className="n-lead">Only the bot&apos;s owner or a Space admin can share facts from it.</p>;
  if (!data) return <Loading rows={1} />;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const draft = { schema_version: 2 as const, capability_key: factKey(label), label: label.trim(), ...(about.trim() ? { description: about.trim() } : {}), audience, expires_at: until ? `${until}T23:59:59.999Z` : null };
    const what = JSON.stringify(draft);
    if (sent.current?.what !== what) sent.current = { what, id: crypto.randomUUID() };
    const id = sent.current.id;
    void act("send", async () => { await submitProjectCoordinationProposal(spaceId, botId, session, id, draft); sent.current = null; setLabel(""); setAbout(""); setUntil(""); setOpen(false); await reload(); }, "Sent to an admin");
  };
  return (
    <div className="n-stack">
      <p className="n-lead">Let the whole Space know one thing from this bot&apos;s work, for example your website address. An admin checks it first. It gives nobody access to the bot.</p>
      {data.proposals.length > 0 && <Rows>{data.proposals.map((item) => <Row key={item.proposal_id} title={item.draft.label} sub={`${FACT_STATE[item.status] ?? item.status} · ${item.draft.audience === "space_members" ? "for everyone" : "for admins"}`}>
        {item.status === "pending" && <Button size="small" busy={busy === item.proposal_id} onClick={() => void act(item.proposal_id, async () => { await withdrawProjectCoordinationProposal(spaceId, botId, session, item.proposal_id, item.revision); await reload(); }, "Taken back")}>Take back</Button>}
      </Row>)}</Rows>}
      {open ? (
        <form className="n-stack" onSubmit={submit}>
          <Field label="The fact"><Input value={label} maxLength={120} required onChange={(event) => setLabel(event.target.value)} placeholder="Our website is brightline.co" /></Field>
          <Field label="More about it, if needed"><TextArea rows={2} value={about} maxLength={500} onChange={(event) => setAbout(event.target.value)} /></Field>
          <Field label="Who will see it"><Select value={audience} onChange={(event) => setAudience(event.target.value === "space_members" ? "space_members" : "space_admins")}><option value="space_admins">Space admins</option><option value="space_members">Everyone in the Space</option></Select></Field>
          <Field label="Until, if it ends"><Input type="date" value={until} onChange={(event) => setUntil(event.target.value)} /></Field>
          <span className="n-line"><Button type="submit" tone="dark" busy={busy === "send"} disabled={!factKey(label)}>Send to an admin</Button><Button onClick={() => setOpen(false)}>Cancel</Button></span>
        </form>
      ) : <span><Button tone="line" icon="plus" onClick={() => setOpen(true)}>Share a fact</Button></span>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}
