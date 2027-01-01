"use client";

import { t as st } from "@/lib/i18n/screens/panels-b";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getBillingInvoices, getBillingModelCatalog, getBillingPlans, getBillingSubscription, getBillingUsageAlerts, getProductUserBillingStatus, openBillingPortal, openCustomerPortal, startCustomerCheckout, startPlanCheckout, startTopupCheckout, USAGE_ALERT_THRESHOLDS, type PaidTier, type PurchaseHistory, type UsageAlertMetric } from "@/lib/api";
import { normalizePlanTier, PLANS } from "@naelao/billing-core";
import { modelLabel } from "@/lib/model-label";
import { changePlan, getSpacePlan, quotePlanChangeRequest, saveAlertThresholds, type SpacePlanResponse } from "@/lib/plan-api";
import { formatCount, formatDate, formatUsd, planLetter, type PlanOfferDto, type PlanQuoteDto } from "@/lib/plan-format";
import { roleAtLeast } from "@/lib/roles";
import { getSpaceUsage } from "@/lib/usage-api";
import { Bar, Button, Failed, Loading, More, Note, PanelHead, Pill, plainError, Row, Rows, Switch, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { IncludedUsage } from "../UsageWindows";
import { Blank, SoftLine, SoftLines, Table, refused } from "./work/parts";
import { compareRows, overLines, planLine, quoteWords } from "./work/plan-words";
import { cycleUsage } from "./work/trend";

type Change = { offer: PlanOfferDto; state: "asking" | "paying" } | { offer: PlanOfferDto; state: "ready"; quote: PlanQuoteDto } | { offer: PlanOfferDto; state: "closed" } | { offer: PlanOfferDto; state: "failed"; text: string; lines?: string[] };
const COUNTED: Record<UsageAlertMetric, () => string> = { spaces: () => st("panelsB.plan.counted.spaces"), kb_docs: () => st("panelsB.plan.counted.docs"), api_calls: () => st("panelsB.plan.counted.api") };

/** What the whole account uses and what models cost. Each part shows on its own, so one that fails hides nothing else.
 *  The server gives these only to some sign-ins; for the others there is nothing to show. */
function Account({ session, spacePlans }: Pick<PanelProps, "session"> & { spacePlans: boolean }) {
  const { data, reload } = useLoad(async () => {
    const [usage, models, plans] = await Promise.allSettled([getBillingUsageAlerts(session), getBillingModelCatalog(session), getBillingPlans(session)]);
    return { usage: usage.status === "fulfilled" ? usage.value : null, models: models.status === "fulfilled" ? models.value : null, plans: plans.status === "fulfilled" ? plans.value.plans : null, broken: [usage, models].some((part) => part.status === "rejected" && !refused(part.reason)) };
  }, []);
  if (!data) return <Loading />;
  const models = (data.models?.models ?? []).filter((item) => !/(^|\/)cloudflare\/|@cf\//i.test(item.model_id));
  const metrics = data.usage ? (Object.keys(COUNTED) as UsageAlertMetric[]).flatMap((key) => data.usage!.metrics[key] ? [{ key, ...data.usage!.metrics[key] }] : []) : [];
  return (
    <>
      {data.broken && !data.usage && !data.models ? <Failed onRetry={() => void reload()}>{st("panelsB.plan.limitsFail")}</Failed> : null}
      {metrics.length ? <More title={st("panelsB.plan.accountLimits")}>{metrics.map((row) => { const full = row.alerts.some((alert) => alert.level === "exceeded"), near = row.alerts.length > 0; return (
        <div key={row.key}><div className="n-line"><span>{COUNTED[row.key]()}</span>{near ? <Pill tone={full ? "red" : "orange"}>{full ? st("panelsB.plan.full") : st("panelsB.plan.pctUsed", { percent: Math.max(...row.alerts.map((alert) => alert.percent)) })}</Pill> : null}<span className="n-push">{formatCount(row.current)} <span className="n-grey">{st("panelsB.plan.ofLimit", { limit: formatCount(row.limit) })}</span></span></div>
          <div style={{ marginTop: 6 }}><Bar label={COUNTED[row.key]()} value={row.limit > 0 ? row.current / row.limit * 100 : 0} color={full ? "var(--ring-fail)" : near ? "var(--t-orange)" : undefined} /></div></div>); })}</More> : null}
      {models.length && data.models ? <More title={st("panelsB.plan.modelCost")}><p className="n-grey n-small">{st("panelsB.plan.everyday", { input: formatCount(data.models.typical_task_tokens.input), output: formatCount(data.models.typical_task_tokens.output) })}</p>
        <Table head={[st("panelsB.plan.colModel"), st("panelsB.plan.colRead"), st("panelsB.plan.colWritten"), st("panelsB.plan.colTask")]} rows={models.map((item) => [item.is_default ? st("panelsB.plan.standard", { model: modelLabel(item.model_id) }) : modelLabel(item.model_id), `$${item.input_usd_per_1k_tokens.toFixed(4)}`, `$${item.output_usd_per_1k_tokens.toFixed(4)}`, `$${item.estimated_cost_per_typical_task_usd.toFixed(4)}`])} /></More> : null}
      {!spacePlans && data.plans?.length ? <More title={st("panelsB.plan.accountPlans")}><Table head={[st("panelsB.plan.colPlan"), st("panelsB.plan.colMonth"), st("panelsB.plan.colCredits"), st("panelsB.plan.colBots")]} rows={data.plans.map((plan) => [plan.byok_only ? st("panelsB.plan.withKey", { plan: plan.tier.replace(/^./, (letter) => letter.toUpperCase()) }) : plan.tier.replace(/^./, (letter) => letter.toUpperCase()), plan.monthly_price_usd ? formatUsd(plan.monthly_price_usd) : st("panelsB.plan.free"), formatCount(plan.monthly_credits), formatCount(plan.max_parallel_workers)])} /></More> : null}
    </>
  );
}


const SHARED = { free: PLANS.FREE, growth: PLANS.STARTER, business: PLANS.PRO } as const;
type SharedTier = keyof typeof SHARED;
const TIER_NAME: Record<SharedTier, string> = { free: "Free", growth: "Growth", business: "Business" };

/** The shared plan this sign-in is on: the team account's, or the one a person pays for. Null when it can't be read. */
async function accountTier(session: PanelProps["session"], rootId: string): Promise<SharedTier | null> {
  let tier: string;
  try { tier = (await getBillingSubscription(session)).plan_tier; }
  catch (cause) {
    if (!refused(cause)) return null;
    const own = await getProductUserBillingStatus(rootId, session).catch(() => null);
    if (!own) return null;
    const paid = own.subscription;
    const ended = paid?.status === "cancelled" && !(Date.parse(paid.current_period_end ?? "") > Date.now());
    tier = paid && !ended && ["active", "trialing", "past_due", "cancelled"].includes(paid.status) ? paid.plan_tier ?? "free" : "free";
  }
  const shared = normalizePlanTier(tier);
  return shared === "STARTER" ? "growth" : shared === "FREE" ? "free" : "business";
}

/** Card, account plan and invoices. A team sign-in pays for the account; a person pays for their own subscription. */
function Payments({ session, help, tier }: Pick<PanelProps, "session"> & { help: string | null | undefined; tier: SharedTier | null | undefined }) {
  const { rootId } = useShell();
  const [busy, setBusy] = React.useState(""), [said, setSaid] = React.useState("");
  const { data, error, reload } = useLoad(async () => {
    try {
      const plans = await getBillingPlans(session);
      const invoices = await getBillingInvoices(session).then((list) => list.data.map((row) => ({ ...row, at: row.paid_at }))).catch((cause) => { if (refused(cause)) return []; throw cause; });
      return { team: true, on: plans.payments_enabled === true, topups: plans.topups ?? [], invoices };
    } catch (cause) {
      if (!refused(cause)) throw cause;
      const own = await getProductUserBillingStatus(rootId, session).catch(() => null) as PurchaseHistory | null;
      // A person's sign-in can't ask whether payments are on; the first try says so.
      return { team: false, on: true, topups: [], invoices: (own?.purchase_history?.purchases ?? []).map((row) => ({ ...row, at: row.purchased_at })) };
    }
  }, [rootId]);
  if (error) return <Failed onRetry={() => void reload()}>{st("panelsB.plan.payFail")}</Failed>;
  if (!data) return <Loading rows={1} />;
  const go = async (what: string, open: () => Promise<string | null>) => {
    setBusy(what); setSaid("");
    try { const url = await open(); if (url) window.location.assign(url); else setSaid(st("panelsB.plan.nothingCharged", { off: st("panelsB.plan.paymentsOff") })); }
    catch (cause) { setSaid(plainError(cause, st("panelsB.plan.pageFail"))); }
    setBusy("");
  };
  const buy = (tier: PaidTier) => void go(tier, () => data.team ? startPlanCheckout(session, tier, window.location.href) : startCustomerCheckout(rootId, session, tier, window.location.href));
  return (
    <div className="n-stack">
      {data.on ? <div className="n-line" style={{ flexWrap: "wrap", gap: 8 }}>
        {tier === "growth" || tier === "business" ? null : <Button tone="line" busy={busy === "growth"} disabled={busy !== ""} onClick={() => buy("growth")}>{st("panelsB.plan.getGrowth")}</Button>}
        {tier === "business" ? null : <Button tone="line" busy={busy === "business"} disabled={busy !== ""} onClick={() => buy("business")}>{st("panelsB.plan.getBusiness")}</Button>}
        <Button tone="line" busy={busy === "card"} disabled={busy !== ""} onClick={() => void go("card", () => data.team ? openBillingPortal(session) : openCustomerPortal(rootId, session))}>{st("panelsB.plan.card")}</Button>
        {data.topups.map((pack) => <Button key={pack.credits} tone="line" busy={busy === `credits-${pack.credits}`} disabled={busy !== ""} onClick={() => void go(`credits-${pack.credits}`, () => startTopupCheckout(session, pack.credits, window.location.href))}>{st("panelsB.plan.buyCredits", { count: formatCount(pack.credits), price: formatUsd(pack.usd) })}</Button>)}
      </div> : <Note>{st("panelsB.plan.paymentsOff")}</Note>}
      {said ? <Note tone="warn">{said}</Note> : null}
      {data.invoices.length ? <Table head={[st("panelsB.plan.paidOn"), st("panelsB.plan.colPlan"), st("panelsB.plan.amount")]} rows={data.invoices.map((row) => [formatDate(row.at), row.plan_tier.replace(/^./, (letter) => letter.toUpperCase()), `${(row.amount_cents / 100).toFixed(2)} ${row.currency}`])} /> : <p className="n-grey">{st("panelsB.plan.noInvoices")}</p>}
      <p className="n-grey n-small">{st("panelsB.plan.extra")}{help ? <> {st("panelsB.plan.needNow")} <a className="n-link" href={/^(https?:|mailto:)/i.test(help) ? help : `mailto:${help}`}>{st("panelsB.plan.askFor")}</a>.</> : null}</p>
    </div>
  );
}

/** The notices a Space gets as its monthly credits run low. */
function Alerts({ spaceId, session, saved, edit }: Pick<PanelProps, "spaceId" | "session"> & { saved: number[]; edit: boolean }) {
  const { say } = useFeedback();
  const [on, setOn] = React.useState(saved), [busy, setBusy] = React.useState(false), [failed, setFailed] = React.useState("");
  const flip = async (value: number, next: boolean) => {
    setBusy(true); setFailed("");
    try { setOn(await saveAlertThresholds(spaceId, session, next ? [...on, value] : on.filter((item) => item !== value))); say(t("t.saved")); }
    catch (cause) { setFailed(plainError(cause, st("panelsB.plan.saveFail"))); }
    setBusy(false);
  };
  return (
    <>
      <Rows label={st("panelsB.plan.lowNotice")}>{USAGE_ALERT_THRESHOLDS.map((value) => <Row key={value} title={value === 100 ? st("panelsB.plan.allUsed") : st("panelsB.plan.pctCredits", { percent: value })}>
        {edit ? <Switch label={st("panelsB.plan.noticeAt", { percent: value })} on={on.includes(value)} disabled={busy} onChange={(next) => void flip(value, next)} /> : <Pill>{on.includes(value) ? st("panelsB.plan.on") : st("panelsB.plan.off")}</Pill>}</Row>)}</Rows>
      {failed ? <Note tone="bad">{failed}</Note> : null}
    </>
  );
}

export default function Plan({ spaceId, session, small }: PanelProps) {
  const { space, manifest, go, rootId } = useShell();
  const { say } = useFeedback();
  const [change, setChange] = React.useState<Change | null>(null);
  const plan = useLoad(async (): Promise<SpacePlanResponse | "closed"> => { try { return await getSpacePlan(spaceId, session); } catch (cause) { if (refused(cause)) return "closed"; throw cause; } }, [spaceId]);
  const account = useLoad(() => accountTier(session, rootId), [rootId]);
  const usage = useLoad(() => getSpaceUsage(spaceId, session, "month").catch(() => null), [spaceId]);
  React.useEffect(() => setChange(null), [spaceId]);
  const head = <PanelHead title={st("panelsB.plan.title")} />;
  if (plan.error) return <>{head}<div style={{ marginTop: 14 }}><Failed onRetry={() => void plan.reload()}>{st("panelsB.plan.loadFail", { error: plan.error })}</Failed></div></>;
  if (!plan.data) return <>{head}<div style={{ marginTop: 14 }}><Loading /></div></>;
  if (plan.data === "closed") return <>{head}<Blank title={st("panelsB.plan.closedTitle")}>{st("panelsB.plan.closedText")}</Blank></>;
  const { plan: sub, offers, usage: seats } = plan.data, used = sub && usage.data ? cycleUsage(usage.data, sub) : null;
  const canChange = roleAtLeast(space?.role, "admin"), help = manifest?.legal?.support_contact;
  const left = sub && used !== null ? Math.max(0, sub.included_credits - used) : null;
  const shared = !sub && !offers.length && account.data ? account.data : null;
  const sharedLine = shared ? `${TIER_NAME[shared]}, ${st("panelsB.plan.creditsMonth", { count: formatCount(SHARED[shared].monthlyCredits) })}` : null;
  if (small && shared) return <>{head}<SoftLines><SoftLine onOpen={() => go("plan")} end={st("panelsB.plan.perMonth", { price: formatUsd(SHARED[shared].monthlyPriceUsd) })}>{TIER_NAME[shared]}</SoftLine></SoftLines></>;
  if (small) return <>{head}<SoftLines>{sub ? <><SoftLine onOpen={() => go("plan")} end={st("panelsB.plan.perMonth", { price: formatUsd(sub.retail_monthly_usd) })}>{sub.name}</SoftLine>{left === null ? null : <SoftLine onOpen={() => go("usage")}>{st("panelsB.plan.left", { left: formatCount(left) })}</SoftLine>}<SoftLine>{st("panelsB.plan.renews", { date: formatDate(sub.cycle_end) })}</SoftLine></> : <span className="n-grey">{st("panelsB.plan.noPlanYet")}</span>}</SoftLines></>;

  const choose = async (offer: PlanOfferDto) => {
    setChange({ offer, state: "asking" });
    try { setChange({ offer, state: "ready", quote: await quotePlanChangeRequest(spaceId, session, offer.level) }); } catch (cause) { setChange({ offer, state: "failed", text: refused(cause) ? st("panelsB.plan.onlyChange") : plainError(cause, st("panelsB.plan.priceFail")) }); }
  };
  const confirm = async (offer: PlanOfferDto) => {
    setChange({ offer, state: "paying" });
    try {
      const result = await changePlan(spaceId, session, offer.level);
      if (result.status === "checkout_required") { setChange({ offer, state: "closed" }); return; }
      if (result.status === "downgrade_blocked") { setChange({ offer, state: "failed", text: st("panelsB.plan.overUse", { plan: offer.name }), lines: overLines(result.violations) }); return; }
      setChange(null); say(result.scheduled ? t("t.movesLater", { plan: offer.name }) : t("t.onPlan", { plan: offer.name }));
      await plan.reload();
    } catch (cause) { setChange({ offer, state: "failed", text: plainError(cause, st("panelsB.plan.changeFail")) }); }
  };
  const next = sub?.pending_downgrade_to ? offers.find((offer) => offer.level === sub.pending_downgrade_to)?.name ?? planLetter(sub.pending_downgrade_to) : null;
  const mine = offers.find((offer) => offer.level === sub?.level), words = change?.state === "ready" ? quoteWords(change.quote, change.offer.name) : null;
  const busy = change?.state === "asking" || change?.state === "paying";
  return (
    <>
      {head}
      {sub ? <p className="n-lead" style={{ marginTop: 4 }}>{left === null ? st("panelsB.plan.creditsMonth", { count: formatCount(sub.included_credits) }) : st("panelsB.plan.creditsOf", { left: formatCount(left), total: formatCount(sub.included_credits) })}{seats?.seats ? `, ${st("panelsB.plan.people", { used: seats.seats.used, allowed: seats.seats.allowed })}` : ""}.{sub.status === "trial" ? ` ${st("panelsB.plan.trial")}` : ""}{next ? ` ${st("panelsB.plan.moving", { plan: next, date: formatDate(sub.cycle_end) })}` : ""}</p> : null}
      {left === 0 ? <div style={{ marginTop: 12 }}><Note tone="bad">{st("panelsB.plan.usedUp", { date: formatDate(sub!.cycle_end) })}</Note></div> : null}
      {sharedLine ? <p className="n-lead" style={{ marginTop: 4 }}>{st("panelsB.plan.yours")}: {sharedLine}.</p> : null}
      {!sub && !sharedLine ? <div style={{ marginTop: 12 }}><Note>{st("panelsB.plan.noPlanYet")}{` ${offers.length ? st("panelsB.plan.pickOne") : st("panelsB.plan.noneHere")}`}</Note></div> : null}

      {offers.length ? <div role="list" aria-label={st("panelsB.plan.plans")} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12, marginTop: 16 }}>
        {offers.map((offer) => { const on = offer.level === sub?.level, picked = change?.offer.level === offer.level; return (
          <div key={offer.level} role="listitem" className="n-box" style={{ display: "flex", flexDirection: "column", gap: 6, ...(on || picked ? { borderColor: "var(--ink)" } : {}) }}>
            <span className="n-line"><strong style={{ fontSize: 15 }}>{offer.name}</strong>{on ? <strong className="n-small n-push" style={{ color: "var(--t-green)" }}>{st("panelsB.plan.yours")}</strong> : null}</span>
            <span><strong className="n-display" style={{ fontSize: 32, lineHeight: 1.2 }}>{formatUsd(offer.retailMonthlyUsd)}</strong> <span className="n-grey">{st("panelsB.plan.aMonth")}</span></span>
            <span>{st("panelsB.plan.creditsMonth", { count: formatCount(offer.includedCredits) })}</span><span className="n-grey">{planLine(offer)}</span>
            <span style={{ marginTop: "auto", paddingTop: 12, minHeight: 48, display: "flex", alignItems: "center" }}>{on ? <span className="n-grey">{st("panelsB.plan.renews", { date: formatDate(sub!.cycle_end) })}</span>
              : canChange ? <Button tone="line" style={{ width: "100%" }} busy={picked && change?.state === "asking"} disabled={busy} onClick={() => void choose(offer)}>{mine && offer.retailMonthlyUsd < mine.retailMonthlyUsd ? st("panelsB.plan.switchTo", { plan: offer.name }) : st("panelsB.plan.moveTo", { plan: offer.name })}</Button> : null}</span>
          </div>); })}
      </div> : null}
      <IncludedUsage spaceId={spaceId} rootId={rootId} session={session} />
      {offers.length && !canChange ? <p className="n-grey n-small" style={{ marginTop: 10 }}>{st("panelsB.plan.onlyChange")}</p> : null}

      {change && change.state !== "asking" ? <div className="n-soft" role="status" style={{ marginTop: 14, padding: "14px 16px", flexWrap: "wrap" }}>
        <span style={{ flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 2 }}>
          {words ? <><strong>{words.title}</strong><span className="n-grey">{words.text}</span></>
            : change.state === "closed" ? <><strong>{st("panelsB.plan.offTitle")}</strong><span className="n-grey">{st("panelsB.plan.offText", { plan: change.offer.name })}</span></>
              : change.state === "failed" ? <><strong>{change.text}</strong>{change.lines?.map((line) => <span key={line} className="n-grey">{line}</span>)}</> : <strong>{st("panelsB.plan.changing")}</strong>}
        </span>
        {words?.yes ? <Button tone="dark" onClick={() => void confirm(change.offer)}>{words.yes}</Button> : null}
        {change.state === "paying" ? <Button tone="dark" busy disabled>{st("panelsB.plan.oneMoment")}</Button> : <Button onClick={() => setChange(null)}>{words?.yes ? st("panelsB.plan.notNow") : st("panelsB.plan.close")}</Button>}
      </div> : null}

      {sub ? <div style={{ marginTop: 18 }}><Alerts key={spaceId} spaceId={spaceId} session={session} saved={plan.data.alert_thresholds ?? [80, 100]} edit={canChange} /></div> : null}

      <div className="n-rows" style={{ marginTop: 18 }}>
        {offers.length ? <More title={st("panelsB.plan.compare")}><Table head={["", ...offers.map((offer) => offer.name)]} rows={compareRows(offers[0]!).map(([label], index) => [label, ...offers.map((offer) => compareRows(offer)[index]![1])])} /></More> : null}
        <Account session={session} spacePlans={offers.length > 0} />
        <More title={st("panelsB.plan.cardInvoices")}><Payments session={session} help={help} tier={account.data} /></More>
      </div>
      <div className="n-line" style={{ marginTop: 14 }}><Button tone="line" onClick={() => go("usage")}>{st("panelsB.plan.seeUse")}</Button></div>
    </>
  );
}
