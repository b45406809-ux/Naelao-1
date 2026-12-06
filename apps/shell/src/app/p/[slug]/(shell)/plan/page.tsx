"use client";

// Plan: the Space's current plan, the template's plan ladder, and a quote-then-confirm plan change.
// No payment UI here: when self-serve changes are off the server answers 409 plan_change_requires_checkout
// and we say checkout is coming. Credit packs are listed but disabled.

import * as React from "react";
import { CREDIT_TOPUP_PACKS } from "@naelao/billing-core";
import { useSessionCredentials } from "@/lib/auth-provider";
import "@/app/live-admin.css";
import { useActiveSpace } from "@/lib/active-space-context";
import { ApiError } from "@/lib/api";
import { changePlan, getSpacePlan, quotePlanChangeRequest, type SpacePlanResponse } from "@/lib/plan-api";
import { capacityRows, formatCount, formatDate, formatUsd, modelTierLabel, planLetter, quoteText, violationLines, windowText, type PlanOfferDto as PlanOffer, type PlanQuoteDto } from "@/lib/plan-format";

type Pending =
  | { level: string; phase: "quoting" }
  | { level: string; phase: "ready"; quote: PlanQuoteDto }
  | { level: string; phase: "confirming"; quote: PlanQuoteDto }
  | { level: string; phase: "checkout"; quote: PlanQuoteDto | null }
  | { level: string; phase: "error"; message: string };


export default function PlanPage() {
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const [data, setData] = React.useState<SpacePlanResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<"forbidden" | "failed" | null>(null);
  const [pending, setPending] = React.useState<Pending | null>(null);

  const load = React.useCallback(() => {
    if (!creds) return;
    setLoading(true); setError(null);
    getSpacePlan(activeSpaceId, creds)
      .then(setData)
      .catch((e) => { setData(null); setError(e instanceof ApiError && (e.status === 403 || e.status === 401) ? "forbidden" : "failed"); })
      .finally(() => setLoading(false));
  }, [creds, activeSpaceId]);
  React.useEffect(() => { load(); }, [load]);

  const sub = data?.plan ?? null;
  const offers = data?.offers ?? [];
  const current = sub?.level ?? null;
  

  async function choose(level: string) {
    if (!creds) return;
    setPending({ level, phase: "quoting" });
    try {
      const quote = await quotePlanChangeRequest(activeSpaceId, creds, level);
      setPending({ level, phase: "ready", quote });
    } catch (e) {
      setPending({ level, phase: "error", message: e instanceof ApiError ? e.message : "Couldn't get a quote. Try again." });
    }
  }

  async function confirm() {
    if (!creds || !pending || pending.phase !== "ready") return;
    const { level, quote } = pending;
    setPending({ level, phase: "confirming", quote });
    try {
      const result = await changePlan(activeSpaceId, creds, level);
      if (result.status === "checkout_required") { setPending({ level, phase: "checkout", quote: result.quote ?? quote }); return; }
      if (result.status === "downgrade_blocked") {
        const lines = violationLines({ violations: result.violations, upgradeTo: null }).map((l) => l.replace(/ needs a higher plan/, ""));
        setPending({ level, phase: "error", message: `Your current settings are above that plan: ${lines.join("; ") || "reduce usage first"}.` });
        return;
      }
      setPending(null);
      load();
    } catch (e) {
      setPending({ level, phase: "error", message: e instanceof ApiError ? e.message : "Couldn't change the plan. Try again." });
    }
  }

  return (
    <div className="lpa-page plan-page">
      <div className="lpa-wrap">
        <header className="lpa-head">
          <h1>Plan</h1>
          <span className="lpa-head-sub">Your plan sets capacity, models and monthly credits.</span>
        </header>

        {loading && !data ? <p className="lpa-status" role="status">Loading…</p> : null}
        {error === "forbidden" ? <div className="lpa-card lpa-note">Only a Space owner or admin can view and change the plan.</div> : null}
        {error === "failed" ? (
          <div className="lpa-alert" role="alert">
            Couldn't load plan details.
            <button type="button" className="lpa-btn lpa-btn-sm" onClick={load}>Retry</button>
          </div>
        ) : null}

        {data ? (
          <>
            <section className="lpa-card" data-testid="current-plan" aria-label="Current plan">
              {sub ? (
                <div className="lpa-meter-head">
                  <span className="lpa-rowtext">
                    <span className="lpa-label">Current plan</span>
                    <strong style={{ fontSize: 22, fontFamily: "var(--lp-head-font)" }}>{sub.name}</strong>
                  </span>
                  <span className="lpa-muted">
                    {formatUsd(sub.retail_monthly_usd)}/month{sub.status === "trial" ? " · trial" : ""} · {formatCount(sub.included_credits)} credits each month
                  </span>
                  <span className="lpa-muted" style={{ marginLeft: "auto" }}>
                    Renews {formatDate(sub.cycle_end)}.{sub.pending_downgrade_to ? ` Moves to ${offers.find((o) => o.level === sub.pending_downgrade_to)?.name ?? planLetter(sub.pending_downgrade_to)} on that date.` : ""}
                  </span>
                </div>
              ) : (
                <div className="lpa-rowtext">
                  <strong>No plan yet.</strong>
                  <span>Pick one below to get monthly credits and capacity.</span>
                </div>
              )}
              {data.usage?.seats ? (
                <p className="lpa-note" style={{ marginTop: 10 }}>{data.usage.seats.used} of {data.usage.seats.allowed} seats in use.</p>
              ) : null}
            </section>

            {pending ? <ChangePanel pending={pending} offers={offers} onConfirm={confirm} onCancel={() => setPending(null)} /> : null}

            {offers.length === 0 ? (
              <div className="lpa-empty">This template doesn't offer plans.</div>
            ) : (
              <div className="lpa-plans">
                {offers.map((offer) => <PlanCard key={offer.level} offer={offer} isCurrent={offer.level === current} busy={!!pending && (pending.phase === "quoting" || pending.phase === "confirming")} onChoose={() => choose(offer.level)} />)}
              </div>
            )}

            <section className="lpa-card" id="credits" aria-labelledby="lpa-credits-title">
              <strong id="lpa-credits-title" className="lpa-card-title">Buy credits</strong>
              <p className="lpa-card-sub" style={{ marginBottom: 14 }}>Extra credits are used after your plan credits and roll over for 12 months.</p>
              <div className="lpa-packs">
                {CREDIT_TOPUP_PACKS.map((pack) => (
                  <div key={pack.credits} className="lpa-pack">
                    <strong>{formatCount(pack.credits)}</strong>
                    <span className="lpa-muted">credits for {formatUsd(pack.usd)}</span>
                    <button type="button" className="lpa-btn lpa-btn-sm" disabled>Coming soon</button>
                  </div>
                ))}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}

function PlanCard({ offer, isCurrent, busy, onChoose }: { offer: PlanOffer; isCurrent: boolean; busy: boolean; onChoose: () => void }) {
  return (
    <div className={`lpa-card lpa-plan${isCurrent ? " is-current" : ""}`} data-level={offer.level}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
        <strong className="lpa-card-title">{offer.name}</strong>
        {isCurrent ? <span className="lpa-tag lpa-tag-ink">Current plan</span> : null}
      </div>
      <div className="lpa-plan-price">{formatUsd(offer.retailMonthlyUsd)}<small> /month</small></div>
      <span className="lpa-muted">{formatCount(offer.includedCredits)} credits included each month</span>
      <dl>
        {capacityRows(offer).map(([label, value]) => (<React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>))}
        <dt>Models</dt><dd>{modelTierLabel(offer.modelCatalog)}</dd>
      </dl>
      <ul>{windowText(offer.windowCredits).map((t) => <li key={t}>{t}</li>)}</ul>
      <div className="lpa-plan-foot">
        {isCurrent ? <button type="button" className="lpa-btn lpa-btn-sm" disabled>Current plan</button> : <button type="button" className="lpa-btn lpa-btn-sm lpa-btn-dark" disabled={busy} onClick={onChoose}>Choose</button>}
      </div>
    </div>
  );
}

function ChangePanel({ pending, offers, onConfirm, onCancel }: { pending: Pending; offers: PlanOffer[]; onConfirm: () => void; onCancel: () => void }) {
  const name = offers.find((o) => o.level === pending.level)?.name ?? `Plan ${pending.level}`;
  return (
    <div className="lpa-card" role="status" data-testid="plan-change" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <strong className="lpa-card-title">Switch to {name}</strong>
      {pending.phase === "quoting" && <div className="lpa-muted">Getting your quote…</div>}
      {(pending.phase === "ready" || pending.phase === "confirming") && (
        <>
          <div>{quoteText(pending.quote)}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="lpa-btn lpa-btn-sm lpa-btn-dark" onClick={onConfirm} disabled={pending.phase === "confirming"}>{pending.phase === "confirming" ? "Confirming…" : "Confirm"}</button>
            <button className="lpa-btn lpa-btn-sm" onClick={onCancel} disabled={pending.phase === "confirming"}>Cancel</button>
          </div>
        </>
      )}
      {pending.phase === "checkout" && (
        <>
          <div>Checkout is coming soon — your plan will change once payment is available.</div>
          <div><button className="lpa-btn lpa-btn-sm" onClick={onCancel}>Close</button></div>
        </>
      )}
      {pending.phase === "error" && (
        <>
          <div role="alert" className="lpa-muted">{pending.message}</div>
          <div><button className="lpa-btn lpa-btn-sm" onClick={onCancel}>Close</button></div>
        </>
      )}
    </div>
  );
}
