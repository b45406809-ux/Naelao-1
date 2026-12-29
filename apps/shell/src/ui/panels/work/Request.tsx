"use client";

// One paused action or question, with everything a person needs to decide.

import * as React from "react";
import { Icon } from "../../icons";
import { RequestCard, requestOf } from "../../chat/cards";
import { Button, Input, Pill } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { ago, clock, shortDate, timeLeft, timeOf } from "./format";
import { threadPath, useAsker, type useDecide } from "./parts";
import { actionSource, actionTitle, askTitle, details, isQuestion, moneyOf, outcomeOf, type Ask } from "./requests";

type Decide = ReturnType<typeof useDecide>;

/** Yes, no, or no with a note. */
function Decision({ item, decide, canChangeRules }: { item: Ask; decide: Decide; canChangeRules: boolean }) {
  const [why, setWhy] = React.useState<string | null>(null);
  const busy = decide.busy === item.id;
  if (why !== null) return (
    <form className="n-line" onSubmit={(event) => { event.preventDefault(); if (why.trim()) void decide.decide(item, "no", why); }}>
      <Input autoFocus value={why} onChange={(event) => setWhy(event.target.value)} placeholder="What should change?" aria-label="What should change" style={{ flex: "1 1 200px", width: "auto" }} />
      <Button type="submit" size="big" tone="dark" busy={busy} disabled={!why.trim()}>Send back</Button><Button size="big" disabled={busy} onClick={() => setWhy(null)}>Cancel</Button>
    </form>);
  return (
    <div className="n-line">
      <Button size="big" tone="dark" busy={busy} onClick={() => void decide.decide(item, "yes")}>Approve</Button>
      <Button size="big" disabled={busy} onClick={() => void decide.decide(item, "no")}>Skip</Button>
      <Button size="big" disabled={busy} onClick={() => setWhy("")}>Ask for a change</Button>
      {canChangeRules ? <Button size="big" className="n-grey" disabled={busy} onClick={() => void decide.decide(item, "always")}>Approve and stop asking</Button> : null}
    </div>);
}

export function RequestDetail({ item, decide, plain }: { item: Ask; decide: Decide; /** Under its own row, where the title is already said. */ plain?: boolean }) {
  const { session, spaces, spaceBot, threads, switchSpace, go } = useShell();
  const asker = useAsker()(item);
  const question = isQuestion(item), waiting = item.status === "pending", over = waiting && item.expires_at <= Date.now();
  const money = question ? null : moneyOf(item.tool_input), title = askTitle(item), source = actionSource(item.tool_name), outcome = outcomeOf(item);
  const role = spaces.find((space) => space.id === item.space_id)?.role;
  const thread = asker.here ? threads.find((entry) => entry.session_id === item.session_id) : undefined;
  const lines = question ? [] : details(item.tool_input);
  const answered = item.resolved_at ? timeOf(item.resolved_at) : Number.NaN;
  return (
    <section className="n-stack" aria-label={title} style={{ flex: 1 }}>
      <div className="n-line n-small n-grey">
        <span>{asker.name} asked {ago(item.created_at)}{thread ? <> in <button type="button" className="n-link" onClick={() => go(threadPath(thread, spaceBot?.id))}>{thread.title ?? "a session"}</button></> : null}</span>
        <span className="n-push">{waiting ? timeLeft(item.expires_at) : <Pill tone={outcome.tone}>{outcome.label}</Pill>}</span>
      </div>
      {plain ? null : <h2 style={{ fontSize: money ? 30 : 24 }}>{money ?? title}</h2>}
      {money && !plain ? <p style={{ fontSize: 14 }}>{title}</p> : null}
      {question && waiting && !over ? <RequestCard spaceId={item.space_id} session={session} request={requestOf(item)} who={asker.name} onDone={() => decide.settle(item.id)} /> : null}
      {lines.length ? <dl>{lines.map((line) => (
        <div key={line.key} style={{ display: "flex", flexWrap: "wrap", gap: "2px 16px", padding: "8px 0", borderTop: "1px solid var(--line)" }}>
          <dt className="n-grey" style={{ flex: "1 0 110px" }}>{line.label}</dt><dd style={{ flex: "4 1 220px", minWidth: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 220, overflowY: "auto" }}>{line.value || "Empty"}</dd>
        </div>))}</dl> : null}
      {question || lines.length ? null : <p className="n-grey">It gave no more details.</p>}
      {item.answer && !waiting ? <p><span className="n-grey">Your answer: </span>{item.answer}</p> : null}
      {item.reject_reason ? <p><span className="n-grey">Why not: </span>{item.reject_reason}</p> : null}
      {!waiting && !Number.isNaN(answered) ? <p className="n-grey n-small">Decided {shortDate(answered)}, {clock(answered)}</p> : null}
      {over ? <p className="n-grey">This ran out of time. Ask {asker.name} to try again.</p> : null}
      <div className="n-stack" style={{ marginTop: plain ? 0 : "auto", gap: 10 }}>
        {waiting && !over && !question ? <Decision key={item.id} item={item} decide={decide} canChangeRules={role === "owner" || role === "admin"} /> : null}
        {question ? null : <span className="n-small n-grey">{actionTitle(item.tool_name)}{source ? ` with ${source}` : ""}{waiting ? ". Nothing happens until you say yes." : "."}</span>}
        {asker.here ? null : <span><Button size="small" tone="line" onClick={() => switchSpace(item.space_id)}>Open {item.space_name}<Icon name="next" size={13} /></Button></span>}
      </div>
    </section>
  );
}
