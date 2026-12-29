"use client";

import * as React from "react";
import type { ManagedServiceDashboard, SessionCredentials } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Note, Pill, Row, Rows, Switch, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { Problem, credits, day, moment, useAct, useCall, words } from "../reach/common";
import { MailReader } from "./MailReader";
import { Resources } from "./Resources";
import { alertDelivery, amountIn, amountText, company, costLines, money, type CostLine } from "./services";
import { Later } from "./shared";
import { Video } from "./Video";

interface Scope { spaceId: string; session: SessionCredentials }
type Board = ManagedServiceDashboard;
const SOURCE = { operator_imported: "from bills", provider_api_observed: "as the company reports it" } as const;

/** Services of other companies that bots use: what is rented, what it cost, and when to warn. */
export function Services({ spaceId, session, canManage }: Scope & { canManage: boolean }) {
  if (!canManage) return <span className="n-grey">Owners and admins can see the services here. You connect your own inbox in #channels.</span>;
  return <div><Resources spaceId={spaceId} session={session} /><Later title="Accounts, costs and alerts"><Details spaceId={spaceId} session={session} /></Later></div>;
}

function Details({ spaceId, session }: Scope) {
  const { go, botById } = useShell();
  const call = useCall({ spaceId, session });
  const { data, error, reload } = useLoad(() => call<Board>("managed-service-dashboard"), [call]);
  const { busy, error: failed, act } = useAct();
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading />;
  const mail = data.accounts.filter((item) => item.provider === "agentmail" && item.status === "active");
  const lines = costLines(data);
  return (
    <>
      {data.providerCostAlerts.length > 0 && <Rows label="Alerts">{data.providerCostAlerts.map((alert) => (
        <Row key={alert.id} title={`${company(alert.provider)} reached ${money(alert.limitProviderCostMicros, alert.currency)}`} sub={`${money(alert.observedProviderCostMicros, alert.currency)} from ${day(alert.windowStart)} to ${day(alert.windowEnd)}. ${alertDelivery(alert)}`}>
          <Button size="small" tone="line" busy={busy === alert.id} onClick={() => void act(alert.id, async () => { await call("managed-service-cost-alert-ack", { alert_id: alert.id }, true); await reload(); }, "Done")}>I have seen it</Button>
        </Row>))}</Rows>}
      <Problem>{failed}</Problem>
      {data.operations.some((item) => item.status === "uncertain") && <Note tone="warn">Some orders gave no answer yet. Their credits stay set aside until that is clear.</Note>}
      <Rows label="Connected accounts">
        {data.accounts.map((item) => <Row key={item.id} title={company(item.provider)} sub={[item.connectionMode === "naelao_managed" ? "Through Naelao" : "Your own account", item.projectId ? `for ${botById(item.projectId)?.name ?? "one bot"}` : "for the Space", item.providerPayerType ? `${words(item.providerPayerType).toLowerCase()} pays` : "", item.region?.toUpperCase()].filter(Boolean).join(", ")}><Pill tone={item.status === "active" ? "green" : undefined}>{item.status === "active" ? "On" : words(item.status)}</Pill></Row>)}
        <Row title="Email inboxes" sub="Connect one, or change which bot reads it"><Button size="small" tone="line" onClick={() => go("channels")}>Open channels</Button></Row>
      </Rows>
      {mail.length > 0 && <More title="Read an inbox"><MailReader spaceId={spaceId} session={session} accounts={mail} /></More>}
      <More title="Make videos"><Video spaceId={spaceId} session={session} board={data} onChange={reload} /></More>
      <More title="Costs in the last 30 days">
        {data.usage30d.length > 0 && <Rows label="Credits">{data.usage30d.map((item) => <Row key={`${item.provider}:${item.serviceId}`} title={company(item.provider)} sub={`Used ${item.operations.toLocaleString()} times${item.heldCredits ? `, ${credits(item.heldCredits)} set aside` : ""}`}><span>{credits(item.settledCredits)}</span></Row>)}</Rows>}
        {data.providerCosts30d.length + data.decisionModelCosts30d.length > 0 && <Rows label="What the companies charge">
          {data.providerCosts30d.map((item) => <Row key={`${item.provider}:${item.serviceId}:${item.usageKind}:${item.currency}:${item.provenance}`} title={`${company(item.provider)}, ${words(item.usageKind).toLowerCase()}`} sub={`${words(SOURCE[item.provenance])}, ${item.receiptCount.toLocaleString()} counted`}><span>{money(item.providerCostMicros, item.currency)}</span></Row>)}
          {data.decisionModelCosts30d.map((item) => <Row key={`${item.modelId}:${item.evidenceSource}`} title="Small decisions" sub={`${company(item.provider)}, ${item.modelId}, ${item.receiptCount.toLocaleString()} counted`}><span>{money(item.providerCostMicros, item.currency)}</span></Row>)}
        </Rows>}
        {lines.length === 0 && data.usage30d.length === 0 ? <span className="n-grey">Nothing was spent on services.</span> : <span className="n-small n-grey">The bill of a company can differ from this.</span>}
      </More>
      {lines.length > 0 && <More title="Warn me about costs"><span className="n-grey">You get an alert when 30 days cost more than this. Nothing is stopped.</span>{lines.map((line) => <Warn key={`${line.key}:${line.limit}:${line.email}`} line={line} spaceId={spaceId} session={session} onSaved={reload} />)}</More>}
      <More title="What this Space may use"><span className="n-grey">Plan: {words(data.planTier)}</span>{data.capabilities.length === 0 ? <span className="n-grey">No services are set up here.</span> : <Rows>{data.capabilities.map((item) => (
        <Row key={`${item.provider}:${item.serviceId}`} title={`${company(item.provider)}, ${words(item.serviceId).toLowerCase()}`} sub={[
          item.entitlements.length ? item.entitlements.map((right) => `${words(right.operation)}: ${right.creditsPerOperation !== null ? credits(right.creditsPerOperation) : `up to ${credits(right.maxCreditsPerOperation)}`}${right.maxOperationsPerPeriod ? `, ${right.maxOperationsPerPeriod} per period` : ""}${right.eligibleForConfiguredRegion ? "" : ` (only in ${right.region})`}`).join(". ") : "Not in your plan",
          item.providerConfiguration.ready ? "" : "Naelao has not finished setting it up", item.state === "verified" && item.validUntil ? `Checked, good until ${moment(item.validUntil)}` : "", item.regions.length ? `Regions: ${item.regions.join(", ")}` : ""].filter(Boolean).join(". ")}><span>{item.state === "verified" ? "Ready" : words(item.state)}</span></Row>))}</Rows>}</More>
    </>
  );
}

function Warn({ line, spaceId, session, onSaved }: Scope & { line: CostLine; onSaved: () => Promise<void> }) {
  const call = useCall({ spaceId, session });
  const { busy, error, act } = useAct();
  const [typed, setTyped] = React.useState(line.limit === null ? "" : amountText(line.limit));
  const [email, setEmail] = React.useState(line.email);
  const limit = amountIn(typed);
  const save = (next: number | null) => act("save", async () => { await call("managed-service-cost-budget", { provider: line.provider, service_id: line.serviceId, provenance: line.provenance, currency: line.currency, limit_provider_cost_micros: next, email_alerts_enabled: next !== null && email }, true); await onSaved(); }, next === null ? "Alert removed" : "Saved");
  return (
    <form className="n-stack" style={{ gap: 10, paddingBottom: 12 }} onSubmit={(event) => { event.preventDefault(); if (limit !== null) void save(limit); }}>
      <Field label={`${company(line.provider)} ${SOURCE[line.provenance]}, ${money(line.spent, line.currency)} so far${line.reached ? ". Over the limit" : ""}`} hint={typed && limit === null ? "Type an amount up to 1,000,000." : undefined}><Input inputMode="decimal" placeholder={`Amount in ${line.currency}`} value={typed} onChange={(event) => setTyped(event.target.value)} /></Field>
      <span className="n-line"><Switch label="Email me too" on={email} onChange={setEmail} /><span>Email me too</span><span className="n-push" />{line.limit !== null && <Button size="small" disabled={busy !== null} onClick={() => void save(null)}>Remove</Button>}<Button size="small" type="submit" tone="line" busy={busy === "save"} disabled={limit === null}>Save</Button></span>
      <Problem>{error}</Problem>
    </form>
  );
}
