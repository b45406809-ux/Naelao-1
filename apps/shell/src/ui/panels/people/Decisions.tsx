"use client";

// Decisions a bot wrote down for its work. They count only after its owner or an admin said yes.

import * as React from "react";
import { listProjectJournalDecisions, reviewProjectJournalDecision, type ProjectJournalDecision } from "@/lib/api";
import { Button, Empty, Failed, Field, Input, Loading, More, Note, Row, Rows, Select, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { ago } from "../work/format";
import { Problem, useAct, type Scope } from "./parts";
import { plainName } from "./words";

export function Decisions({ spaceId, session }: Scope) {
  const { bots, spaceBot } = useShell();
  const everyone = [...bots, ...(spaceBot ? [spaceBot] : [])].filter((bot) => bot.status !== "archived");
  const [picked, setPicked] = React.useState(""), id = picked || everyone[0]?.id || "";
  const { data, error, reload } = useLoad(async () => id ? listProjectJournalDecisions(spaceId, id, session) : null, [spaceId, id]);
  const name = everyone.find((bot) => bot.id === id)?.name ?? "This bot", all = data?.decisions ?? [], open = all.filter((item) => item.status === "proposed"), active = all.filter((item) => item.status === "active");
  return (
    <div className="n-stack">
      <p className="n-lead">Bots can write down a decision for later, like which price list counts. It holds once someone says yes.</p>
      <Select aria-label="Whose decisions" value={id} onChange={(event) => setPicked(event.target.value)} style={{ maxWidth: 280 }}>{everyone.map((bot) => <option key={bot.id} value={bot.id}>{bot.role === "space" ? "Space bot" : bot.name}</option>)}</Select>
      {error ? <Failed onRetry={() => void reload()}>The decisions did not load.</Failed> : !data ? <Loading rows={2} /> : <>
        {open.map((item) => <Open key={item.id} spaceId={spaceId} session={session} botId={id} name={name} item={item} rivals={active.filter((other) => other.topicKey === item.topicKey)} mayReview={data.can_review} onDone={reload} />)}
        {active.length ? <Rows label="Decided">{active.map((item) => <Row key={item.id} title={item.proposal} sub={`${plainName(item.topicKey)}${item.reviewedAt ? `, agreed ${ago(item.reviewedAt)}` : ""}${item.workspaceStatus === "stale" ? ". The bot's files changed since, so check it still fits" : ""}`} />)}</Rows> : null}
        {data.legacy_active_decisions.length ? <More title="Older notes nobody checked"><ul className="n-stack" style={{ gap: 6 }}>{data.legacy_active_decisions.map((line, index) => <li key={index}>{line}</li>)}</ul></More> : null}
        {!open.length && !active.length ? <Empty title="No decisions yet"><span>When {name} wants to settle something for good, it shows up here.</span></Empty> : null}
      </>}
    </div>
  );
}

function Open({ spaceId, session, botId, name, item, rivals, mayReview, onDone }: Scope & { botId: string; name: string; item: ProjectJournalDecision; rivals: ProjectJournalDecision[]; mayReview: boolean; onDone: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [note, setNote] = React.useState(""), [replaces, setReplaces] = React.useState(rivals.length === 1 ? rivals[0]!.id : "");
  const blocked = item.workspaceStatus === "stale" || item.workspaceStatus === "unavailable";
  const answer = (outcome: "approve" | "reject") => void act(outcome, async () => { try { await reviewProjectJournalDecision(spaceId, botId, item.id, session, { expectedRevision: item.revision, outcome, ...(note.trim() ? { reviewNote: note.trim() } : {}), ...(outcome === "approve" && replaces ? { supersedes: replaces } : {}) }); } finally { await onDone(); } }, outcome === "approve" ? "Decided" : "Turned down");
  return (
    <article className="n-box n-stack" style={{ gap: 10 }}>
      <span className="n-grey n-small">{plainName(item.topicKey)}, {name} asked {ago(item.proposedAt)}</span>
      <strong style={{ fontSize: 15 }}>{item.proposal}</strong>
      <p className="n-grey">{item.rationale}</p>
      {item.interfaces.length ? <p className="n-grey n-small">About: {item.interfaces.join(", ")}</p> : null}
      {blocked ? <Note tone="warn">{item.workspaceStatus === "stale" ? "The bot's files changed after it wrote this, so you can only say no. It can ask again." : "We couldn't check the bot's files, so you can only say no for now."}</Note> : null}
      {mayReview ? <>
        {rivals.length ? <Field label="It replaces"><Select value={replaces} onChange={(event) => setReplaces(event.target.value)}><option value="">Choose the old decision</option>{rivals.map((other) => <option key={other.id} value={other.id}>{other.proposal}</option>)}</Select></Field> : null}
        <Input aria-label="A note, if you like" placeholder="A note, if you like" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
        <Problem>{error}</Problem>
        <div className="n-line"><Button tone="dark" busy={busy === "approve"} disabled={blocked || (rivals.length > 0 && !replaces)} onClick={() => answer("approve")}>Yes, decide this</Button><Button busy={busy === "reject"} onClick={() => answer("reject")}>No</Button></div>
      </> : <p className="n-grey">Only {name}&apos;s owner or an admin can answer.</p>}
    </article>
  );
}
