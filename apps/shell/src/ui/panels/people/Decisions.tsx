"use client";

// Decisions a bot wrote down for its work. They count only after its owner or an admin said yes.

import { t } from "@/lib/i18n/screens/people";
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
  const name = everyone.find((bot) => bot.id === id)?.name ?? t("people.dec.thisBot"), all = data?.decisions ?? [], open = all.filter((item) => item.status === "proposed"), active = all.filter((item) => item.status === "active");
  return (
    <div className="n-stack">
      <p className="n-lead">{t("people.dec.lead")}</p>
      <Select aria-label={t("people.dec.whose")} value={id} onChange={(event) => setPicked(event.target.value)} style={{ maxWidth: 280 }}>{everyone.map((bot) => <option key={bot.id} value={bot.id}>{bot.role === "space" ? t("people.dec.spaceBot") : bot.name}</option>)}</Select>
      {error ? <Failed onRetry={() => void reload()}>{t("people.dec.failed")}</Failed> : !data ? <Loading rows={2} /> : <>
        {open.map((item) => <Open key={item.id} spaceId={spaceId} session={session} botId={id} name={name} item={item} rivals={active.filter((other) => other.topicKey === item.topicKey)} mayReview={data.can_review} onDone={reload} />)}
        {active.length ? <Rows label={t("people.dec.decided")}>{active.map((item) => <Row key={item.id} title={item.proposal} sub={`${plainName(item.topicKey)}${item.reviewedAt ? `, ${t("people.dec.agreed", { when: ago(item.reviewedAt) })}` : ""}${item.workspaceStatus === "stale" ? `. ${t("people.dec.stale")}` : ""}`} />)}</Rows> : null}
        {data.legacy_active_decisions.length ? <More title={t("people.dec.older")}><ul className="n-stack" style={{ gap: 6 }}>{data.legacy_active_decisions.map((line, index) => <li key={index}>{line}</li>)}</ul></More> : null}
        {!open.length && !active.length ? <Empty title={t("people.dec.none")}><span>{t("people.dec.noneText", { name })}</span></Empty> : null}
      </>}
    </div>
  );
}

function Open({ spaceId, session, botId, name, item, rivals, mayReview, onDone }: Scope & { botId: string; name: string; item: ProjectJournalDecision; rivals: ProjectJournalDecision[]; mayReview: boolean; onDone: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [note, setNote] = React.useState(""), [replaces, setReplaces] = React.useState(rivals.length === 1 ? rivals[0]!.id : "");
  const blocked = item.workspaceStatus === "stale" || item.workspaceStatus === "unavailable";
  const answer = (outcome: "approve" | "reject") => void act(outcome, async () => { try { await reviewProjectJournalDecision(spaceId, botId, item.id, session, { expectedRevision: item.revision, outcome, ...(note.trim() ? { reviewNote: note.trim() } : {}), ...(outcome === "approve" && replaces ? { supersedes: replaces } : {}) }); } finally { await onDone(); } }, outcome === "approve" ? t("people.dec.approved") : t("people.dec.turnedDown"));
  return (
    <article className="n-box n-stack" style={{ gap: 10 }}>
      <span className="n-grey n-small">{t("people.dec.asked", { topic: plainName(item.topicKey), name, when: ago(item.proposedAt) })}</span>
      <strong style={{ fontSize: 15 }}>{item.proposal}</strong>
      <p className="n-grey">{item.rationale}</p>
      {item.interfaces.length ? <p className="n-grey n-small">{t("people.dec.about", { list: item.interfaces.join(", ") })}</p> : null}
      {blocked ? <Note tone="warn">{item.workspaceStatus === "stale" ? t("people.dec.staleWarn") : t("people.dec.unavailableWarn")}</Note> : null}
      {mayReview ? <>
        {rivals.length ? <Field label={t("people.dec.replaces")}><Select value={replaces} onChange={(event) => setReplaces(event.target.value)}><option value="">{t("people.dec.chooseOld")}</option>{rivals.map((other) => <option key={other.id} value={other.id}>{other.proposal}</option>)}</Select></Field> : null}
        <Input aria-label={t("people.dec.note")} placeholder={t("people.dec.note")} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
        <Problem>{error}</Problem>
        <div className="n-line"><Button tone="dark" busy={busy === "approve"} disabled={blocked || (rivals.length > 0 && !replaces)} onClick={() => answer("approve")}>{t("people.dec.yesDecide")}</Button><Button busy={busy === "reject"} onClick={() => answer("reject")}>{t("people.no")}</Button></div>
      </> : <p className="n-grey">{t("people.dec.onlyOwner", { name })}</p>}
    </article>
  );
}
