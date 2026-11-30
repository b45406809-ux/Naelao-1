"use client";

// Usage (B3): read-only view of usage_events for this Space. Records only; reading it never charges anything.
// GET /v1/spaces/:id/usage is owner/admin only; other members get a clear message.

import * as React from "react";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { ApiError } from "@/lib/api";
import { getSpaceUsage } from "@/lib/usage-api";
import { categoryBars, dayBars, formatCredits, formatTokens, isUsageEmpty, type UsagePeriod, type UsageSummary } from "@/lib/usage-format";

export default function UsagePage() {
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

  return (
    <div className="page-view usage-page">
      <style>{`.usage-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.usage-page table{width:100%;border-collapse:collapse;font-size:12.5px}.usage-page td,.usage-page th{padding:6px 4px;text-align:left;overflow-wrap:anywhere}.usage-page .num{text-align:right;white-space:nowrap}@media (max-width:900px){.usage-grid{grid-template-columns:1fr}}`}</style>
      <div className="page-header" style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <div>
          <div className="page-title">Usage</div>
          <div className="page-subtitle">What this Space has used. Usage is recorded only; you are not charged from this page.</div>
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          {([["month", "This month"], ["30d", "Last 30 days"]] as Array<[UsagePeriod, string]>).map(([p, label]) => (
            <button key={p} className="btn btn-ghost btn-sm" onClick={() => setPeriod(p)}
              style={period === p ? { background: "var(--accent-dim)", color: "var(--accent)", borderColor: "var(--accent)" } : undefined}>{label}</button>
          ))}
        </div>
      </div>

      {loading && !data && <div style={{ color: "var(--text3)", fontSize: 12.5 }}>Loading…</div>}
      {error === "forbidden" && <div style={{ color: "var(--text3)", fontSize: 13 }}>Only the Space owner or an admin can see usage.</div>}
      {error === "failed" && (
        <div style={{ color: "#dc2626", fontSize: 12.5 }}>Couldn't load usage. <button className="btn btn-ghost btn-sm" onClick={load}>Retry</button></div>
      )}
      {data && isUsageEmpty(data) && <div style={{ color: "var(--text3)", fontSize: 13, padding: "24px 0" }}>No usage recorded in this period yet.</div>}
      {data && !isUsageEmpty(data) && (
        <>
          <div className="card" style={{ cursor: "default", marginBottom: 16 }}>
            <div className="card-sub">Credits used ({period === "month" ? "this month" : "last 30 days"})</div>
            <div className="card-value" style={{ overflowWrap: "anywhere" }}>{formatCredits(data.totals.cost_credits)}</div>
            <div className="card-sub">{data.totals.events.toLocaleString("en-US")} recorded events · 1 credit = $0.01</div>
          </div>
          <div className="usage-grid">
            <div className="card" style={{ cursor: "default" }}>
              <div className="section-label">By category</div>
              {cats.map((c) => (
                <div key={c.key} style={{ marginBottom: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, gap: 8 }}><span>{c.label}</span><span>{c.cost_credits.toLocaleString("en-US")}</span></div>
                  <div style={{ height: 6, borderRadius: 3, background: "var(--border, #0001)" }}><div style={{ height: 6, borderRadius: 3, background: "var(--accent)", width: `${Math.max(2, c.share * 100)}%` }} /></div>
                </div>
              ))}
            </div>
            <div className="card" style={{ cursor: "default" }}>
              <div className="section-label">Top models</div>
              {data.by_model.length === 0 ? <div style={{ color: "var(--text3)", fontSize: 12.5 }}>No model usage.</div> : (
                <table><thead><tr><th>Model</th><th className="num">Tokens</th><th className="num">Credits</th></tr></thead>
                  <tbody>{data.by_model.slice(0, 10).map((m) => (
                    <tr key={m.model_id}><td>{m.model_id}</td><td className="num">{formatTokens(m.tokens)}</td><td className="num">{m.cost_credits.toLocaleString("en-US")}</td></tr>
                  ))}</tbody></table>
              )}
            </div>
          </div>
          <div className="card" style={{ cursor: "default", marginTop: 16 }}>
            <div className="section-label">By day</div>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 90 }}>
              {days.map((d) => (
                <div key={d.day} title={`${d.day}: ${d.cost_credits} credits`} style={{ flex: 1, minWidth: 0, borderRadius: 2, background: "var(--accent)", opacity: d.cost_credits > 0 ? 1 : 0.15, height: Math.max(2, d.share * 86) }} />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
