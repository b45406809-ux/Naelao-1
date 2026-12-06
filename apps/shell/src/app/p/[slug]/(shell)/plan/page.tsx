"use client";

// Plan: the Space's current plan, the template's plan ladder, and a quote-then-confirm plan change.
// No payment UI here: when self-serve changes are off the server answers 409 plan_change_requires_checkout
// and we say checkout is coming. Credit packs are listed but disabled.

import * as React from "react";
import { CREDIT_TOPUP_PACKS } from "@naelao/billing-core";
import { useSessionCredentials } from "@/lib/auth-provider";
import { LivePage, LivePageHeader } from "@/components/live/LivePage";
import "@/app/live-pages-ws-admin.css";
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

const CSS = `.plan-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;align-items:stretch}
.plan-card{cursor:default;display:flex;flex-direction:column;gap:8px;min-width:0}.plan-card:hover{transform:none;box-shadow:none}
.plan-card.current{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent)}
.plan-card dl{display:grid;grid-template-columns:1fr auto;gap:3px 10px;margin:0;font-size:12.5px}.plan-card dt{color:var(--text3)}.plan-card dd{margin:0;text-align:right;color:var(--text)}
.plan-card ul{margin:0;padding-left:16px;font-size:12px;color:var(--text2)}
.plan-panel{margin-top:14px;padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--surface);font-size:13px;display:flex;flex-direction:column;gap:8px;overflow-wrap:anywhere}
.plan-packs{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
@media (max-width:900px){.plan-grid{grid-template-columns:1fr}}`;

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
    <LivePage className="plan-page">
      <style>{CSS}</style>
      <LivePageHeader title="Plan" sub="Choose the plan that fits how you use this Space. Your plan sets capacity, models and monthly credits." />

      {loading && !data && <div style={{ color: "var(--text3)", fontSize: 12.5 }}>Loading…</div>}
      {error === "forbidden" && <div className="plan-panel">Only a Space owner or admin can view and change the plan.</div>}
      {error === "failed" && <div className="plan-panel" role="alert">Couldn't load plan details. <button className="btn btn-ghost btn-sm" onClick={load}>Retry</button></div>}

      {data && (
        <>
          <div className="plan-panel" style={{ marginTop: 0, marginBottom: 14 }} data-testid="current-plan">
            {sub ? (
              <>
                <div><strong>{sub.name}</strong> — {formatUsd(sub.retail_monthly_usd)}/month{sub.status === "trial" ? " (trial)" : ""}</div>
                <div style={{ color: "var(--text2)" }}>Renews {formatDate(sub.cycle_end)}.{sub.pending_downgrade_to ? ` Moves to ${offers.find((o) => o.level === sub.pending_downgrade_to)?.name ?? planLetter(sub.pending_downgrade_to)} on that date.` : ""}</div>
              </>
            ) : <div><strong>No plan yet.</strong> <span style={{ color: "var(--text2)" }}>Pick one below to get monthly credits and capacity.</span></div>}
          </div>

          {offers.length === 0 ? (
            <div style={{ color: "var(--text3)", fontSize: 12.5 }}>This template doesn't offer plans.</div>
          ) : (
            <div className="plan-grid">
              {offers.map((offer) => <PlanCard key={offer.level} offer={offer} isCurrent={offer.level === current} busy={!!pending && (pending.phase === "quoting" || pending.phase === "confirming")} onChoose={() => choose(offer.level)} />)}
            </div>
          )}

          {pending && <ChangePanel pending={pending} offers={offers} onConfirm={confirm} onCancel={() => setPending(null)} />}

          <div className="section-label" style={{ marginTop: 8 }}>Buy credits</div>
          <div style={{ fontSize: 12.5, color: "var(--text2)", marginBottom: 8 }}>Extra credits are used after your plan credits and roll over for 12 months.</div>
          <div className="plan-packs">
            {CREDIT_TOPUP_PACKS.map((pack) => (
              <div key={pack.credits} className="card" style={{ cursor: "default" }}>
                <div className="card-value">{formatCount(pack.credits)}</div>
                <div className="card-sub">credits for {formatUsd(pack.usd)}</div>
                <button className="btn btn-ghost btn-sm" disabled style={{ marginTop: 8 }}>Coming soon</button>
              </div>
            ))}
          </div>
        </>
      )}
    </LivePage>
  );
}

function PlanCard({ offer, isCurrent, busy, onChoose }: { offer: PlanOffer; isCurrent: boolean; busy: boolean; onChoose: () => void }) {
  return (
    <div className={`card plan-card${isCurrent ? " current" : ""}`} data-level={offer.level}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
        <div className="card-title" style={{ marginBottom: 0 }}>{offer.name}</div>
        {isCurrent && <span style={{ fontSize: 11, color: "var(--accent)" }}>Current plan</span>}
      </div>
      <div className="card-value">{formatUsd(offer.retailMonthlyUsd)}<span style={{ fontSize: 12, color: "var(--text3)" }}> /month</span></div>
      <div className="card-sub">{formatCount(offer.includedCredits)} credits included each month</div>
      <dl>
        {capacityRows(offer).map(([label, value]) => (<React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>))}
        <dt>Models</dt><dd>{modelTierLabel(offer.modelCatalog)}</dd>
      </dl>
      <ul>{windowText(offer.windowCredits).map((t) => <li key={t}>{t}</li>)}</ul>
      <div style={{ marginTop: "auto", paddingTop: 6 }}>
        {isCurrent ? <button className="btn btn-ghost btn-sm" disabled>Current plan</button> : <button className="btn btn-primary btn-sm" disabled={busy} onClick={onChoose}>Choose</button>}
      </div>
    </div>
  );
}

function ChangePanel({ pending, offers, onConfirm, onCancel }: { pending: Pending; offers: PlanOffer[]; onConfirm: () => void; onCancel: () => void }) {
  const name = offers.find((o) => o.level === pending.level)?.name ?? `Plan ${pending.level}`;
  return (
    <div className="plan-panel" role="status" data-testid="plan-change">
      <div><strong>Switch to {name}</strong></div>
      {pending.phase === "quoting" && <div style={{ color: "var(--text3)" }}>Getting your quote…</div>}
      {(pending.phase === "ready" || pending.phase === "confirming") && (
        <>
          <div>{quoteText(pending.quote)}</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary btn-sm" onClick={onConfirm} disabled={pending.phase === "confirming"}>{pending.phase === "confirming" ? "Confirming…" : "Confirm"}</button>
            <button className="btn btn-ghost btn-sm" onClick={onCancel} disabled={pending.phase === "confirming"}>Cancel</button>
          </div>
        </>
      )}
      {pending.phase === "checkout" && (
        <>
          <div>Checkout is coming soon — your plan will change once payment is available.</div>
          <div><button className="btn btn-ghost btn-sm" onClick={onCancel}>Close</button></div>
        </>
      )}
      {pending.phase === "error" && (
        <>
          <div role="alert" style={{ color: "var(--text2)" }}>{pending.message}</div>
          <div><button className="btn btn-ghost btn-sm" onClick={onCancel}>Close</button></div>
        </>
      )}
    </div>
  );
}
