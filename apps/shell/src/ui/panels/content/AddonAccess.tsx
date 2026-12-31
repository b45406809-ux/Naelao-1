"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import {
  approveProjectExtensionResourceGrant, getProjectExtensionResourceGrants, getProjectExtensionResourceUsage, revokeProjectExtensionResourceGrant, setProjectExtensionResourceBudget,
  type ProjectExtensionResourceGrantSnapshot, type ProjectExtensionResourceRequirement, type ProjectExtensionResourceUsageSnapshot,
} from "@/lib/api";
import { Bar, Button, Dialog, Failed, Field, Input, Loading, More, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { words } from "../reach/common";
import { ago, count } from "../work/format";
import { capWords, costWords, dollars, limitLine, operationWord, readBudget, spent, wantedTargets, wantedTitle, type Wanted } from "./addon-access";
import { niceName } from "./addons";
import { fileSize } from "./files";

type Here = Scope & { botId: string; installId: string; name: string };
const status = (cause: unknown) => (cause as { status?: number } | null)?.status;
/** The server answers with bare codes here; say what they mean. */
const explain = async <T,>(run: Promise<T>): Promise<T> => run.catch((cause: unknown) => {
  const code = status(cause);
  throw code === 403 ? new Error("Only the owner of this bot can see and change this.") : code === 404 ? new Error("This version can't be checked, so nothing can be allowed for it.")
    : code === 409 ? new Error("It changed in the meantime, or it is still on. Pause it, then try again.") : cause;
});

/** What one add-on may use, what it may spend, and what it did. Nothing is allowed until the owner says so. */
export function AddonAccess({ spaceId, session, botId, installId, name, requirements }: Here & { requirements: ProjectExtensionResourceRequirement[] }) {
  const { confirm, say } = useFeedback();
  const load = useLoad(() => explain(getProjectExtensionResourceGrants(spaceId, botId, installId, session)), [spaceId, botId, installId, session]);
  const usage = useLoad(() => explain(getProjectExtensionResourceUsage(spaceId, botId, installId, session)), [spaceId, botId, installId, session]);
  const [asking, setAsking] = React.useState<Wanted | null>(null);
  const data = load.data;
  if (!data) return load.error ? <Failed onRetry={() => void load.reload()}>{load.error}</Failed> : <Loading rows={2} />;
  const on = data.installation.status === "active", cost = costWords();
  const grantOf = (item: Wanted) => data.grants.find((grant) => grant.requirement_id === item.requirement_id);
  const refresh = async () => { await Promise.all([load.reload(), usage.reload()]); };
  return <>
    <Rows label="What it may use">{data.requirements.map((item) => {
      const grant = grantOf(item), ok = grant?.status === "approved", targets = wantedTargets(item);
      return <Row key={item.requirement_id} title={wantedTitle(item)} sub={ok ? `Allowed: ${[...grant.operations.map(operationWord), ...grant.tables.map((one) => niceName(one))].join(", ").toLowerCase()}` : `Not allowed yet${targets.length ? `. It asks for ${targets.join(", ")}` : ""}`}>
        {!on && <Button size="small" tone="line" onClick={() => setAsking(item)}>{ok ? "Change" : "Allow"}</Button>}
        {ok && <Button size="small" onClick={() => confirm({ title: `Take this away from ${name}?`, text: `It can no longer: ${wantedTitle(item).toLowerCase()}. What it already kept stays.`, yes: "Take away", red: true,
          run: async () => { await explain(revokeProjectExtensionResourceGrant(spaceId, botId, installId, session, { requirement_id: item.requirement_id, expected_revision: grant.revision })); await refresh(); say(t("t.takenAway")); } })}>Take away</Button>}
      </Row>;
    })}</Rows>
    {on && <p className="n-small n-grey">To allow more, pause it first.</p>}
    <Budget {...{ spaceId, session, botId, installId, name }} budget={data.budget} cost={cost} onSaved={refresh} />
    {usage.error ? <Failed onRetry={() => void usage.reload()}>{usage.error}</Failed> : usage.data ? <Spent usage={usage.data} stored={data.object_usage} /> : <Loading rows={1} />}
    {asking && <Allow {...{ spaceId, session, botId, installId, name }} item={asking} grant={grantOf(asking)} limits={limitLine(requirements, asking.requirement_id)} onClose={() => setAsking(null)} onDone={async () => { setAsking(null); await refresh(); say(t("t.allowed")); }} />}
  </>;
}

function Allow({ spaceId, session, botId, installId, name, item, grant, limits, onClose, onDone }: Here & { item: Wanted; grant: ProjectExtensionResourceGrantSnapshot["grants"][number] | undefined; limits: string | null; onClose: () => void; onDone: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const before = grant?.status === "approved" ? grant : undefined;
  const [doing, setDoing] = React.useState<string[]>(before?.operations ?? []);
  const [tables, setTables] = React.useState<string[]>(before?.tables ?? []);
  const needsTables = item.kind === "structured_data", others = [...item.requested_workflows, ...item.requested_publications ?? []];
  const ticks = (label: string, ids: string[], on: string[], set: (next: string[]) => void, word: (id: string) => string) => (
    <fieldset className="n-stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}><legend className="n-label">{label}</legend>
      {ids.map((id) => <label key={id} className="n-line"><input type="checkbox" checked={on.includes(id)} onChange={(event) => set(event.target.checked ? [...on, id] : on.filter((one) => one !== id))} />{word(id)}</label>)}</fieldset>);
  return (
    <Dialog title={`${wantedTitle(item)}?`} onClose={onClose}>
      <div className="n-stack">
        <p className="n-lead">Tick what {name} may do. It can do nothing else.</p>
        {ticks("It may", item.requested_operations.map((one) => one.id), doing, setDoing, operationWord)}
        {needsTables && ticks("In these tables", item.requested_tables, tables, setTables, niceName)}
        {others.length > 0 && <p className="n-small n-grey">Only for: {others.map((id) => niceName(id).toLowerCase()).join(", ")}.</p>}
        {limits && <p className="n-small n-grey">{limits}</p>}
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" busy={busy === "allow"} disabled={!doing.length || (needsTables && !tables.length)} onClick={() => void act("allow", async () => {
          await explain(approveProjectExtensionResourceGrant(spaceId, botId, installId, session, { requirement_id: item.requirement_id, expected_revision: grant?.revision ?? 0, operations: doing, tables }));
          await onDone();
        })}>Allow</Button></div>
      </div>
    </Dialog>
  );
}

function Budget({ spaceId, session, botId, installId, name, budget, cost, onSaved }: Here & { budget: ProjectExtensionResourceGrantSnapshot["budget"]; cost: string | null; onSaved: () => Promise<void> }) {
  const { confirm, say } = useFeedback();
  const [run, setRun] = React.useState(String(budget?.max_run_credits ?? ""));
  const [month, setMonth] = React.useState(String(budget?.monthly_credits ?? ""));
  const [problem, setProblem] = React.useState("");
  const same = budget && run === String(budget.max_run_credits) && month === String(budget.monthly_credits);
  const save = () => {
    const next = readBudget(run, month);
    if ("problem" in next) { setProblem(next.problem); return; }
    setProblem("");
    confirm({ title: `Let ${name} spend up to ${next.month.toLocaleString(dateLocale())} credits a month?`, text: `That is ${dollars(next.month)}, and at most ${dollars(next.run)} in one run. It stops by itself at the limit.`, yes: "Set the limit",
      run: async () => { await explain(setProjectExtensionResourceBudget(spaceId, botId, installId, session, { expected_revision: budget?.revision ?? 0, max_run_credits: next.run, monthly_credits: next.month })); await onSaved(); say(t("t.limitSet")); } });
  };
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <span className="n-label">What it may spend</span>
      {cost && <p className="n-small n-grey">{cost}</p>}
      <div className="n-line" style={{ alignItems: "flex-end" }}>
        <Field label="Credits in one run"><Input type="number" inputMode="numeric" min={1} step={1} value={run} onChange={(event) => setRun(event.target.value)} /></Field>
        <Field label="Credits in a month"><Input type="number" inputMode="numeric" min={1} step={1} value={month} onChange={(event) => setMonth(event.target.value)} /></Field>
        <Button type="submit" tone="line" disabled={!run || !month || Boolean(same)}>{budget ? "Change the limit" : "Set the limit"}</Button>
      </div>
      <span className="n-small n-grey">One credit is one US cent.</span>
      {problem && <Note tone="bad">{problem}</Note>}
    </form>
  );
}

const line = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(", ");
function Spent({ usage, stored }: { usage: ProjectExtensionResourceUsageSnapshot; stored: ProjectExtensionResourceGrantSnapshot["object_usage"] }) {
  const now = spent(usage), cap = capWords(usage.cap_status), units = usage.resource_units, parts = usage.dependency_inventory, accounts = usage.provider_dependencies;
  return <>
    <span className="n-small">{now.line}</span>
    {now.percent !== null && <Bar thin value={now.percent} label="Part of this month's limit that is used" />}
    {cap.tone && <Note tone={cap.tone}>{cap.text}</Note>}
    <More title="What it did and needs">
      <Rows>
        <Row title="Files it keeps" sub={stored.object_count ? `${count(stored.object_count, "file")}, ${fileSize(stored.bytes)}` : "None"} />
        <Row title="Work this month" sub={line(count(units.invocations, "call"), count(units.job_units, "job"), `${fileSize(units.request_response_bytes)} moved`)} />
        <Row title="Estimate" sub={`About ${count(usage.estimated_unit_credits.credits, "credit")} for that work. This is a guess and is not charged.`} />
        {parts.declared.map((item) => <Row key={`${item.extensionId}@${item.version}`} title={`Needs ${niceName(item.extensionId)}`} sub={line(`version ${item.version}`, parts.active.some((one) => one.extensionId === item.extensionId && one.version === item.version && one.manifestSha256 === item.manifestSha256) ? "on" : "not on in that version")} />)}
        {accounts.declared.map((item) => { const mine = accounts.configured.find((one) => one.connection_id === item.connection_id && one.provider === item.provider); return <Row key={item.connection_id} title={`${niceName(item.provider)} account`} sub={line(item.purpose, mine ? mine.status === "active" ? "connected" : "the sign-in stopped working" : item.required ? "not connected yet" : "not connected, you can leave it out")} />; })}
      </Rows>
      {usage.provider_cleanup.length > 0 && <Rows label="Connecting and cleaning up">{usage.provider_cleanup.map((item, index) => <Row key={index} title={line(niceName(item.provider), item.operation === "setup" ? "connecting" : "cleaning up")} sub={line(item.status === "complete" ? "Done" : item.status === "pending" ? "Not confirmed yet" : "Do this in your account there", ago(item.updated_at))} />)}</Rows>}
      {usage.receipts.length > 0 && <Rows label="Its last jobs">{usage.receipts.map((item) => <Row key={item.job_id} title={niceName(item.requirement_id)} sub={line(words(item.status), item.dispatch_attempts > 1 && `${item.dispatch_attempts} tries`, fileSize(item.payload_bytes), ago(item.created_at))} />)}</Rows>}
      {usage.operations.length > 0 && <Rows label="When it used something">{usage.operations.map((item) => <Row key={item.lease_id} title={line(operationWord(item.operation_id), item.table_name && niceName(item.table_name))} sub={line(words(item.status), ago(item.created_at))} />)}</Rows>}
      {!usage.receipts.length && !usage.operations.length && <span className="n-small n-grey">It has not used anything yet.</span>}
    </More>
  </>;
}
