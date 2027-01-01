"use client";

import { dateLocale } from "@/lib/i18n/translator";
import { t } from "@/lib/i18n/screens/machines";
import * as React from "react";
import type { ManagedServiceDashboard, SessionCredentials } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Note, Pill, Row, Rows, Switch, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { Problem, credits, day, moment, useAct, useCall, words } from "../reach/common";
import { Resources } from "./Resources";
import { counted } from "./machines";
import { alertDelivery, amountIn, amountText, company, costLines, money, type CostLine } from "./services";
import { Later } from "./shared";
import { Video } from "./Video";

interface Scope { spaceId: string; session: SessionCredentials }
type Board = ManagedServiceDashboard;
const SOURCE = { operator_imported: "machines.sourceBills", provider_api_observed: "machines.sourceReported" } as const;

/** Services of other companies that bots use: what is rented, what it cost, and when to warn. */
export function Services({ spaceId, session, canManage }: Scope & { canManage: boolean }) {
  if (!canManage) return <span className="n-grey">{t("machines.ownersSeeServices")}</span>;
  return <div><Resources spaceId={spaceId} session={session} /><Later title={t("machines.accountsCosts")}><Details spaceId={spaceId} session={session} /></Later></div>;
}

function Details({ spaceId, session }: Scope) {
  const { botById } = useShell();
  const call = useCall({ spaceId, session });
  const { data, error, reload } = useLoad(() => call<Board>("managed-service-dashboard"), [call]);
  const { busy, error: failed, act } = useAct();
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading />;
  const lines = costLines(data);
  return (
    <>
      {data.providerCostAlerts.length > 0 && <Rows label={t("machines.alerts")}>{data.providerCostAlerts.map((alert) => (
        <Row key={alert.id} title={t("machines.companyReached", { company: company(alert.provider), amount: money(alert.limitProviderCostMicros, alert.currency) })} sub={t("machines.amountRange", { amount: money(alert.observedProviderCostMicros, alert.currency), from: day(alert.windowStart), to: day(alert.windowEnd), delivery: alertDelivery(alert) })}>
          <Button size="small" tone="line" busy={busy === alert.id} onClick={() => void act(alert.id, async () => { await call("managed-service-cost-alert-ack", { alert_id: alert.id }, true); await reload(); }, t("machines.done"))}>{t("machines.seenIt")}</Button>
        </Row>))}</Rows>}
      <Problem>{failed}</Problem>
      {data.operations.some((item) => item.status === "uncertain") && <Note tone="warn">{t("machines.uncertainOrders")}</Note>}
      {data.accounts.length > 0 && <Rows label={t("machines.connectedAccounts")}>
        {data.accounts.map((item) => <Row key={item.id} title={company(item.provider)} sub={[item.connectionMode === "naelao_managed" ? t("machines.throughNaelao") : t("machines.ownAccount"), item.projectId ? t("machines.forName", { name: botById(item.projectId)?.name ?? t("machines.oneBotLower") }) : t("machines.forSpace"), item.providerPayerType ? t("machines.whoPays", { who: words(item.providerPayerType).toLowerCase() }) : "", item.region?.toUpperCase()].filter(Boolean).join(", ")}><Pill tone={item.status === "active" ? "green" : undefined}>{item.status === "active" ? t("machines.on") : words(item.status)}</Pill></Row>)}
      </Rows>}
      <More title={t("machines.makeVideos")}><Video spaceId={spaceId} session={session} board={data} onChange={reload} /></More>
      <More title={t("machines.costs30")}>
        {data.usage30d.length > 0 && <Rows label={t("machines.credits")}>{data.usage30d.map((item) => <Row key={`${item.provider}:${item.serviceId}`} title={company(item.provider)} sub={`${t("machines.usedTimes", { times: counted("machines.timeCount", item.operations) })}${item.heldCredits ? `, ${t("machines.amountAside", { credits: credits(item.heldCredits) })}` : ""}`}><span>{credits(item.settledCredits)}</span></Row>)}</Rows>}
        {data.providerCosts30d.length + data.decisionModelCosts30d.length > 0 && <Rows label={t("machines.companiesCharge")}>
          {data.providerCosts30d.map((item) => <Row key={`${item.provider}:${item.serviceId}:${item.usageKind}:${item.currency}:${item.provenance}`} title={`${company(item.provider)}, ${words(item.usageKind).toLowerCase()}`} sub={t("machines.counted", { source: words(t(SOURCE[item.provenance])), number: item.receiptCount.toLocaleString(dateLocale()) })}><span>{money(item.providerCostMicros, item.currency)}</span></Row>)}
          {data.decisionModelCosts30d.map((item) => <Row key={`${item.modelId}:${item.evidenceSource}`} title={t("machines.smallDecisions")} sub={t("machines.decisionSub", { company: company(item.provider), model: item.modelId, number: item.receiptCount.toLocaleString(dateLocale()) })}><span>{money(item.providerCostMicros, item.currency)}</span></Row>)}
        </Rows>}
        {lines.length === 0 && data.usage30d.length === 0 ? <span className="n-grey">{t("machines.nothingSpent")}</span> : <span className="n-small n-grey">{t("machines.billDiffers")}</span>}
      </More>
      {lines.length > 0 && <More title={t("machines.warnMe")}><span className="n-grey">{t("machines.warnText")}</span>{lines.map((line) => <Warn key={`${line.key}:${line.limit}:${line.email}`} line={line} spaceId={spaceId} session={session} onSaved={reload} />)}</More>}
      <More title={t("machines.spaceMayUse")}><span className="n-grey">{t("machines.planName", { plan: words(data.planTier) })}</span>{data.capabilities.length === 0 ? <span className="n-grey">{t("machines.noServices")}</span> : <Rows>{data.capabilities.map((item) => (
        <Row key={`${item.provider}:${item.serviceId}`} title={`${company(item.provider)}, ${words(item.serviceId).toLowerCase()}`} sub={[
          item.entitlements.length ? item.entitlements.map((right) => `${words(right.operation)}: ${right.creditsPerOperation !== null ? credits(right.creditsPerOperation) : t("machines.upToCredits", { credits: credits(right.maxCreditsPerOperation) })}${right.maxOperationsPerPeriod ? `, ${t("machines.perPeriod", { number: right.maxOperationsPerPeriod })}` : ""}${right.eligibleForConfiguredRegion ? "" : ` ${t("machines.onlyIn", { region: String(right.region) })}`}`).join(". ") : t("machines.notInPlan"),
          item.state === "verified" && item.validUntil ? t("machines.checkedUntil", { time: moment(item.validUntil) }) : "", item.regions.length ? t("machines.regionsList", { list: item.regions.join(", ") }) : ""].filter(Boolean).join(". ")}><span>{item.state === "verified" ? t("machines.ready") : words(item.state)}</span></Row>))}</Rows>}</More>
    </>
  );
}

function Warn({ line, spaceId, session, onSaved }: Scope & { line: CostLine; onSaved: () => Promise<void> }) {
  const call = useCall({ spaceId, session });
  const { busy, error, act } = useAct();
  const [typed, setTyped] = React.useState(line.limit === null ? "" : amountText(line.limit));
  const [email, setEmail] = React.useState(line.email);
  const limit = amountIn(typed);
  const save = (next: number | null) => act("save", async () => { await call("managed-service-cost-budget", { provider: line.provider, service_id: line.serviceId, provenance: line.provenance, currency: line.currency, limit_provider_cost_micros: next, email_alerts_enabled: next !== null && email }, true); await onSaved(); }, next === null ? t("machines.alertRemoved") : t("machines.saved"));
  return (
    <form className="n-stack" style={{ gap: 10, paddingBottom: 12 }} onSubmit={(event) => { event.preventDefault(); if (limit !== null) void save(limit); }}>
      <Field label={t(line.reached ? "machines.soFarOver" : "machines.soFar", { company: company(line.provider), source: t(SOURCE[line.provenance]), amount: money(line.spent, line.currency) })} hint={typed && limit === null ? t("machines.typeAmountUpTo") : undefined}><Input inputMode="decimal" placeholder={t("machines.amountInCurrency", { currency: line.currency })} value={typed} onChange={(event) => setTyped(event.target.value)} /></Field>
      <span className="n-line"><Switch label={t("machines.emailMeToo")} on={email} onChange={setEmail} /><span>{t("machines.emailMeToo")}</span><span className="n-push" />{line.limit !== null && <Button size="small" disabled={busy !== null} onClick={() => void save(null)}>{t("machines.remove")}</Button>}<Button size="small" type="submit" tone="line" busy={busy === "save"} disabled={limit === null}>{t("machines.save")}</Button></span>
      <Problem>{error}</Problem>
    </form>
  );
}
