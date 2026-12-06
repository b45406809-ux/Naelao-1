"use client";

// Usage (B3): read-only view of usage_events for this Space. Records only; reading it never charges anything.
// GET /v1/spaces/:id/usage is owner/admin only; other members get a clear message.

import * as React from "react";
import Link from "next/link";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useProduct } from "@/lib/product-context";
import { LiveCard, LiveChips, LivePage, LivePageHeader, LiveProgress } from "@/components/live/LivePage";
import "@/app/live-pages-ws-admin.css";
import { useActiveSpace } from "@/lib/active-space-context";
import { ApiError } from "@/lib/api";
import { getSpaceUsage } from "@/lib/usage-api";
import { categoryBars, dayBars, formatCredits, formatTokens, isUsageEmpty, type UsagePeriod, type UsageSummary } from "@/lib/usage-format";

const PERIODS: ReadonlyArray<{ key: UsagePeriod; label: string }> = [
  { key: "month", label: "This month" },
  { key: "30d", label: "Last 30 days" },
];

export default function UsagePage() {
  const product = useProduct();
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const [period, setPeriod] = React.useState<UsagePeriod>("month");
  const [data, setData] = React.useState<UsageSummary | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<"forbidden" | "failed" | null>(null);

  const load = React.useCallback(() => {
    if (!creds) return;
    setLoading(true); setError(null);
    getSpaceUsage(activeSpaceId, creds, period)
      .then(setData)
      .catch((e) => { setData(null); setError(e instanceof ApiError && (e.status === 403 || e.status === 401) ? "forbidden" : "failed"); })
      .finally(() => setLoading(false));
  }, [creds, activeSpaceId, period]);
  React.useEffect(() => { load(); }, [load]);

  const cats = data ? categoryBars(data) : [];
  const days = data ? dayBars(data, new Date(data.period.from), new Date(data.period.to)) : [];

  const periodLabel = period === "month" ? "this month" : "last 30 days";
  const meterColors = ["#2147C9", "#1F6B3A", "#6B3FC4", "#C2551A", "#0E7C86", "#5F636B"];
  const colorAt = (i: number): string => meterColors[i % meterColors.length] ?? "#17181C";
  const busiest = days.reduce<(typeof days)[number] | null>((best, d) => (d.cost_credits > (best?.cost_credits ?? 0) ? d : best), null);

  return (
    <LivePage className="usage-page">
      <LivePageHeader
        title="Usage"
        sub="What this Space has used. Usage is recorded only; you are not charged from this page."
        actions={
          <>
            <LiveChips label="Usage period" options={PERIODS} value={period} onChange={setPeriod} />
            <Link className="lp-btn" href={`/p/${product.slug}/plan`}>Change plan</Link>
          </>
        }
      />

      {loading && !data && <div className="lp-note" role="status">Loading…</div>}
      {error === "forbidden" && <LiveCard><div className="lp-note">Only the Space owner or an admin can see usage.</div></LiveCard>}
      {error === "failed" && (
        <div className="lp-alert" role="alert">Couldn't load usage. <button type="button" className="lp-btn lp-btn-sm" onClick={load}>Retry</button></div>
      )}
      {data && isUsageEmpty(data) && <LiveCard><div className="lp-empty">No usage recorded in this period yet.</div></LiveCard>}
      {data && !isUsageEmpty(data) && (
        <>
          <LiveCard>
            <div className="lp-usage-meter-head">
              <strong style={{ overflowWrap: "anywhere" }}>{formatCredits(data.totals.cost_credits)}</strong>
              <span className="lp-card-sub">credits used {periodLabel} · {data.totals.events.toLocaleString("en-US")} recorded events · 1 credit = $0.01</span>
            </div>
            {cats.length > 0 && (
              <>
                <div className="lp-meter lp-usage-meter" role="img" aria-label="Credits by category">
                  {cats.map((c, i) => (
                    <span key={c.key} title={`${c.label}: ${c.cost_credits.toLocaleString("en-US")}`} style={{ width: `${Math.max(1, c.share * 100)}%`, background: colorAt(i) }} />
                  ))}
                </div>
                <div className="lp-legend">
                  {cats.map((c, i) => (
                    <span key={c.key}><i style={{ background: colorAt(i) }} />{c.label} {c.cost_credits.toLocaleString("en-US")}</span>
                  ))}
                </div>
              </>
            )}
          </LiveCard>

          <div className="lp-grid lp-grid-main">
            <LiveCard title="By day" sub={periodLabel}>
              <div className="lp-bars" style={{ height: 140 }}>
                {days.map((d) => (
                  <span key={d.day} title={`${d.day}: ${d.cost_credits} credits`} style={{ opacity: d.cost_credits > 0 ? 1 : 0.15, height: `${Math.max(2, d.share * 100)}%` }} />
                ))}
              </div>
              <div className="lp-legend" style={{ justifyContent: "space-between", marginTop: 8 }}>
                <span>{days[0]?.day}</span>
                <span>{days[days.length - 1]?.day}</span>
              </div>
              {busiest && <p className="lp-note" style={{ marginTop: 10 }}>Busiest: {busiest.day} · {busiest.cost_credits.toLocaleString("en-US")} credits.</p>}
            </LiveCard>

            <LiveCard title="By category">
              <div className="lp-list">
                {cats.map((c, i) => (
                  <div key={c.key} className="lp-row" style={{ minHeight: 48 }}>
                    <span className="lp-row-text">
                      <strong>{c.label}</strong>
                      <LiveProgress value={c.share} color={colorAt(i)} />
                    </span>
                    <span className="lp-row-end lp-num">{c.cost_credits.toLocaleString("en-US")}</span>
                  </div>
                ))}
              </div>
            </LiveCard>
          </div>

          <LiveCard title="Top models">
            {data.by_model.length === 0 ? <div className="lp-empty">No model usage.</div> : (
              <table className="data-table">
                <thead><tr><th>Model</th><th className="num">Tokens</th><th className="num">Credits</th></tr></thead>
                <tbody>{data.by_model.slice(0, 10).map((m) => (
                  <tr key={m.model_id}><td>{m.model_id}</td><td className="num">{formatTokens(m.tokens)}</td><td className="num">{m.cost_credits.toLocaleString("en-US")}</td></tr>
                ))}</tbody>
              </table>
            )}
          </LiveCard>
        </>
      )}
    </LivePage>
  );
}
