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
import { ago } from "../work/format";
import { capWords, costWords, dollars, limitLine, operationWord, readBudget, spent, wantedTargets, wantedTitle, type Wanted } from "./addon-access";
import { niceName } from "./addons";
import { fileSize } from "./files";
import { t as st } from "@/lib/i18n/screens/content";

type Here = Scope & { botId: string; installId: string; name: string };
const status = (cause: unknown) => (cause as { status?: number } | null)?.status;
/** The server answers with bare codes here; say what they mean. */
const explain = async <T,>(run: Promise<T>): Promise<T> => run.catch((cause: unknown) => {
  const code = status(cause);
  throw code === 403 ? new Error(st("content.access.ownerOnly")) : code === 404 ? new Error(st("content.access.cantCheck"))
    : code === 409 ? new Error(st("content.access.conflict")) : cause;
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
    <Rows label={st("content.access.mayUse")}>{data.requirements.map((item) => {
      const grant = grantOf(item), ok = grant?.status === "approved", targets = wantedTargets(item);
      return <Row key={item.requirement_id} title={wantedTitle(item)} sub={ok ? st("content.access.allowed", { list: [...grant.operations.map(operationWord), ...grant.tables.map((one) => niceName(one))].join(", ").toLowerCase() }) : targets.length ? st("content.access.notYetAsks", { list: targets.join(", ") }) : st("content.access.notYet")}>
        {!on && <Button size="small" tone="line" onClick={() => setAsking(item)}>{ok ? st("content.change") : st("content.access.allow")}</Button>}
        {ok && <Button size="small" onClick={() => confirm({ title: st("content.access.takeAwayTitle", { name }), text: st("content.access.takeAwayText", { what: wantedTitle(item).toLowerCase() }), yes: st("content.access.takeAway"), red: true,
          run: async () => { await explain(revokeProjectExtensionResourceGrant(spaceId, botId, installId, session, { requirement_id: item.requirement_id, expected_revision: grant.revision })); await refresh(); say(t("t.takenAway")); } })}>{st("content.access.takeAway")}</Button>}
      </Row>;
    })}</Rows>
    {on && <p className="n-small n-grey">{st("content.access.pauseFirst")}</p>}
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
  const providerCandidates = item.shared_record_candidates ?? [];
  const [providerInstallationId, setProviderInstallationId] = React.useState(providerCandidates.some(candidate => candidate.instanceId === before?.shared_provider_instance_id)
    ? before?.shared_provider_instance_id ?? "" : providerCandidates[0]?.instanceId ?? "");
  const needsTables = item.kind === "structured_data" || item.kind === "shared_records", others = [...item.requested_workflows, ...item.requested_publications ?? []];
  const ticks = (label: string, ids: string[], on: string[], set: (next: string[]) => void, word: (id: string) => string) => (
    <fieldset className="n-stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}><legend className="n-label">{label}</legend>
      {ids.map((id) => <label key={id} className="n-line"><input type="checkbox" checked={on.includes(id)} onChange={(event) => set(event.target.checked ? [...on, id] : on.filter((one) => one !== id))} />{word(id)}</label>)}</fieldset>);
  return (
    <Dialog title={`${wantedTitle(item)}?`} onClose={onClose}>
      <div className="n-stack">
        <p className="n-lead">{st("content.access.tick", { name })}</p>
        {ticks(st("content.access.itMay"), item.requested_operations.map((one) => one.id), doing, setDoing, operationWord)}
        {needsTables && ticks(st("content.access.inTables"), item.requested_tables, tables, setTables, niceName)}
        {item.kind === "shared_records" && <label className="n-stack" style={{ gap: 6 }}><span className="n-label">Provider installation</span>
          <select className="n-input" value={providerInstallationId} onChange={(event) => setProviderInstallationId(event.target.value)}>
            {providerCandidates.map((candidate) => <option key={candidate.instanceId} value={candidate.instanceId}>
              {candidate.instanceKey || "default"} · {candidate.instanceId}
            </option>)}
          </select>
        </label>}
        {others.length > 0 && <p className="n-small n-grey">{st("content.access.onlyFor", { list: others.map((id) => niceName(id).toLowerCase()).join(", ") })}</p>}
        {limits && <p className="n-small n-grey">{limits}</p>}
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("content.notNow")}</Button><Button size="big" tone="dark" busy={busy === "allow"} disabled={!doing.length || (needsTables && !tables.length)
          || item.kind === "shared_records" && !providerInstallationId} onClick={() => void act("allow", async () => {
          await explain(approveProjectExtensionResourceGrant(spaceId, botId, installId, session, { requirement_id: item.requirement_id,
            expected_revision: grant?.revision ?? 0, operations: doing, tables, ...(item.kind === "shared_records" ? { source_installation_id: providerInstallationId } : {}) }));
          await onDone();
        })}>{st("content.access.allow")}</Button></div>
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
    confirm({ title: st("content.budget.title", { name, credits: next.month.toLocaleString(dateLocale()) }), text: st("content.budget.text", { month: dollars(next.month), run: dollars(next.run) }), yes: st("content.budget.set"),
      run: async () => { await explain(setProjectExtensionResourceBudget(spaceId, botId, installId, session, { expected_revision: budget?.revision ?? 0, max_run_credits: next.run, monthly_credits: next.month })); await onSaved(); say(t("t.limitSet")); } });
  };
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <span className="n-label">{st("content.budget.maySpend")}</span>
      {cost && <p className="n-small n-grey">{cost}</p>}
      <div className="n-line" style={{ alignItems: "flex-end" }}>
        <Field label={st("content.budget.perRun")}><Input type="number" inputMode="numeric" min={1} step={1} value={run} onChange={(event) => setRun(event.target.value)} /></Field>
        <Field label={st("content.budget.perMonth")}><Input type="number" inputMode="numeric" min={1} step={1} value={month} onChange={(event) => setMonth(event.target.value)} /></Field>
        <Button type="submit" tone="line" disabled={!run || !month || Boolean(same)}>{budget ? st("content.budget.change") : st("content.budget.set")}</Button>
      </div>
      <span className="n-small n-grey">{st("content.budget.oneCredit")}</span>
      {problem && <Note tone="bad">{problem}</Note>}
    </form>
  );
}

const line = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(", ");
function Spent({ usage, stored }: { usage: ProjectExtensionResourceUsageSnapshot; stored: ProjectExtensionResourceGrantSnapshot["object_usage"] }) {
  const now = spent(usage), cap = capWords(usage.cap_status), units = usage.resource_units, parts = usage.dependency_inventory, accounts = usage.provider_dependencies;
  return <>
    <span className="n-small">{now.line}</span>
    {now.percent !== null && <Bar thin value={now.percent} label={st("content.usage.bar")} />}
    {cap.tone && <Note tone={cap.tone}>{cap.text}</Note>}
    <More title={st("content.usage.more")}>
      <Rows>
        <Row title={st("content.usage.files")} sub={stored.object_count ? st("content.usage.fileCount", { count: stored.object_count, shown: stored.object_count.toLocaleString(dateLocale()), size: fileSize(stored.bytes) }) : st("content.usage.none")} />
        <Row title={st("content.usage.work")} sub={line(st("content.usage.calls", { count: units.invocations, shown: units.invocations.toLocaleString(dateLocale()) }), st("content.usage.jobs", { count: units.job_units, shown: units.job_units.toLocaleString(dateLocale()) }), st("content.usage.moved", { size: fileSize(units.request_response_bytes) }))} />
        <Row title={st("content.usage.estimate")} sub={st("content.usage.about", { count: usage.estimated_unit_credits.credits, shown: usage.estimated_unit_credits.credits.toLocaleString(dateLocale()) })} />
        {parts.declared.map((item) => <Row key={`${item.extensionId}@${item.version}`} title={st("content.usage.needs", { name: niceName(item.extensionId) })} sub={line(st("content.versionLower", { version: item.version }), parts.active.some((one) => one.extensionId === item.extensionId && one.version === item.version && one.manifestSha256 === item.manifestSha256) ? st("content.usage.depOn") : st("content.usage.depOff"))} />)}
        {accounts.declared.map((item) => { const mine = accounts.configured.find((one) => one.connection_id === item.connection_id && one.provider === item.provider); return <Row key={item.connection_id} title={st("content.usage.account", { name: niceName(item.provider) })} sub={line(item.purpose, mine ? mine.status === "active" ? st("content.usage.connected") : st("content.usage.signInStopped") : item.required ? st("content.usage.notConnected") : st("content.usage.optional"))} />; })}
      </Rows>
      {usage.provider_cleanup.length > 0 && <Rows label={st("content.usage.cleanupTitle")}>{usage.provider_cleanup.map((item, index) => <Row key={index} title={line(niceName(item.provider), item.operation === "setup" ? st("content.usage.connecting") : st("content.usage.cleaning"))} sub={line(item.status === "complete" ? st("content.done") : item.status === "pending" ? st("content.usage.notConfirmed") : st("content.usage.doItThere"), ago(item.updated_at))} />)}</Rows>}
      {usage.receipts.length > 0 && <Rows label={st("content.usage.lastJobs")}>{usage.receipts.map((item) => <Row key={item.job_id} title={niceName(item.requirement_id)} sub={line(words(item.status), item.dispatch_attempts > 1 && st("content.usage.tries", { count: item.dispatch_attempts }), fileSize(item.payload_bytes), ago(item.created_at))} />)}</Rows>}
      {usage.operations.length > 0 && <Rows label={st("content.usage.usedWhen")}>{usage.operations.map((item) => <Row key={item.lease_id} title={line(operationWord(item.operation_id), item.table_name && niceName(item.table_name))} sub={line(words(item.status), ago(item.created_at))} />)}</Rows>}
      {!usage.receipts.length && !usage.operations.length && <span className="n-small n-grey">{st("content.usage.nothing")}</span>}
    </More>
  </>;
}
