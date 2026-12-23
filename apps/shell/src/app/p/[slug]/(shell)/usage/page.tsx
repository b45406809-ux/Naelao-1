"use client";

// Usage — rebuilt from the Live plan boards LPUsage (desktop) and MUsage (phone): a credits-of-plan
// meter, a pace forecast, the last 14 days as bars, "who paid for what" and limits.
//
// Data: GET /v1/spaces/:id/usage (owner/admin only; records only, reading it never charges
// anything) and the Space plan (GET /plan) for the monthly allowance. Billing returns category,
// bot, chat, model, and payer breakdowns; per-bot caps remain in each bot's settings.

import * as React from "react";
import Link from "next/link";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useProduct } from "@/lib/product-context";
import { useActiveSpace } from "@/lib/active-space-context";
import { ApiError, listProjects, listSessions, listSpaceMembers, listThreads } from "@/lib/api";
import { getSpaceUsage } from "@/lib/usage-api";
import { getSpacePlan, type SpacePlanResponse } from "@/lib/plan-api";
import { categoryBars, formatCredits, formatTokens, isUsageEmpty, type UsagePeriod, type UsageSummary, usageSummaryCsv, usageRowName } from "@/lib/usage-format";
import { BOT_COLORS } from "@/lib/bot-color";
import { UsageWindowSection } from "@/components/UsageWindowSection";
import "@/app/live-admin.css";

const PERIODS: ReadonlyArray<{ key: UsagePeriod; label: string }> = [
  { key: "month", label: "This month" },
  { key: "30d", label: "Last 30 days" },
];

const PAYER_LABELS: Record<string, { label: string; sub: string }> = {
  plan_quota: { label: "Space plan", sub: "Paid from this Space's monthly credits" },
  platform: { label: "Platform", sub: "Covered by Naelao" },
  legacy: { label: "Older records", sub: "Recorded before payers were tracked" },
  user: { label: "The person who asked", sub: "In group chats the person who asks pays" },
  guest: { label: "Guests", sub: "Guests from other businesses pay from their own plan" },
};

function lastDays(u: UsageSummary, count: number, now = new Date()): Array<{ day: string; credits: number }> {
  const out: Array<{ day: string; credits: number }> = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ day, credits: u.by_day[day] ?? 0 });
  }
  return out;
}

function shortDate(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString([], { day: "numeric", month: "short", timeZone: "UTC" });
}

export default function UsagePage() {
  const product = useProduct();
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const [period, setPeriod] = React.useState<UsagePeriod>("month");
  const [data, setData] = React.useState<UsageSummary | null>(null);
  const [recent, setRecent] = React.useState<UsageSummary | null>(null);
  const [plan, setPlan] = React.useState<SpacePlanResponse | null>(null);
  const [numberLocale, setNumberLocale] = React.useState("en-US");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<"forbidden" | "failed" | null>(null);

  const [names, setNames] = React.useState<ReadonlyMap<string, string>>(new Map());
  // Names come only from lists this person may already read; a list that fails just leaves short ids.
  React.useEffect(() => {
    if (!creds) return;
    let stale = false;
    setNames(new Map());
    void Promise.allSettled([
      listProjects(activeSpaceId, creds).then((all) => all.map((p) => [p.id, p.role === "space" ? "Space bot" : p.name] as const)),
      listThreads(activeSpaceId, creds).then((all) => all.map((t) => [t.id, t.title ?? ""] as const)),
      listSessions(activeSpaceId, creds, 100).then((all) => all.map((s) => [s.id, s.title ?? ""] as const)),
      listSpaceMembers(activeSpaceId, creds).then((all) => all.map((m) => [m.end_user_id, m.display_name ?? ""] as const)),
    ]).then((lists) => {
      if (!stale) setNames(new Map(lists.flatMap((list) => (list.status === "fulfilled" ? list.value : [])).filter(([, name]) => name)));
    });
    return () => { stale = true; };
  }, [creds, activeSpaceId]);

  const load = React.useCallback(() => {
    if (!creds) return;
    setLoading(true);
    setError(null);
    getSpaceUsage(activeSpaceId, creds, period)
      .then(setData)
      .catch((e) => {
        setData(null);
        setError(e instanceof ApiError && (e.status === 403 || e.status === 401) ? "forbidden" : "failed");
      })
      .finally(() => setLoading(false));
    // The 14-day chart always reads the rolling 30-day window so it is complete on the 1st too.
    getSpaceUsage(activeSpaceId, creds, "30d").then(setRecent).catch(() => setRecent(null));
    getSpacePlan(activeSpaceId, creds).then(setPlan).catch(() => setPlan(null));
  }, [creds, activeSpaceId, period]);
  React.useEffect(() => {
    load();
  }, [load]);
  React.useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.language) setNumberLocale(navigator.language);
  }, []);

  const cats = data ? categoryBars(data) : [];
  const used = data?.totals.cost_credits ?? 0;
  const allowance = plan?.plan?.included_credits ?? 0;
  const share = allowance > 0 ? used / allowance : null;
  const days = recent ? lastDays(recent, 14) : [];
  const dayMax = Math.max(1, ...days.map((d) => d.credits));
  const busiest = days.reduce<{ day: string; credits: number } | null>((best, d) => (d.credits > 0 && (!best || d.credits > best.credits) ? d : best), null);

  let forecast: string | null = null;
  if (plan?.plan && allowance > 0 && period === "month") {
    const start = new Date(plan.plan.cycle_start).getTime();
    const end = new Date(plan.plan.cycle_end).getTime();
    const now = Date.now();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && now > start) {
      const elapsedDays = Math.max(1, (now - start) / 86_400_000);
      const perDay = used / elapsedDays;
      if (perDay > 0) {
        const runOut = start + (allowance / perDay) * 86_400_000;
        forecast =
          runOut < end
            ? `At this pace the plan credits run out on ${new Date(runOut).toLocaleDateString([], { day: "numeric", month: "short" })}, before the plan renews on ${new Date(end).toLocaleDateString([], { day: "numeric", month: "short" })}.`
            : `At this pace the plan credits last until the plan renews on ${new Date(end).toLocaleDateString([], { day: "numeric", month: "short" })}.`;
      }
    }
  }

  const payers = data ? Object.entries(data.by_payer_kind).sort((a, b) => b[1].cost_credits - a[1].cost_credits) : [];

  const downloadCsv = () => {
    if (!data) return;
    const url = URL.createObjectURL(new Blob([usageSummaryCsv(data)], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `space-usage-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="lpa-page usage-page">
      <div className="lpa-wrap">
        <header className="lpa-head">
          <h1>Usage</h1>
          <span className="lpa-head-sub">What this Space used. Reading this page never charges anything.</span>
          <div className="lpa-head-end">
            <div className="lpa-chips" role="group" aria-label="Usage period">
              {PERIODS.map((p) => (
                <button key={p.key} type="button" className="lpa-chip" aria-pressed={period === p.key} onClick={() => setPeriod(p.key)}>
                  {p.label}
                </button>
              ))}
            </div>
            <Link className="lpa-btn" href={`/p/${product.slug}/plan`}>
              Change plan
            </Link>
            <Link className="lpa-btn lpa-btn-dark" href={`/p/${product.slug}/plan#credits`}>
              Buy credits
            </Link>
            {data ? <button className="lpa-btn" type="button" onClick={downloadCsv}>Export CSV</button> : null}
          </div>
        </header>

        {loading && !data ? (
          <p className="lpa-status" role="status">
            Loading…
          </p>
        ) : null}
        {error === "forbidden" ? <div className="lpa-card lpa-note">Only the Space owner or an admin can see usage.</div> : null}
        {error === "failed" ? (
          <div className="lpa-alert" role="alert">
            Couldn't load usage.
            <button type="button" className="lpa-btn lpa-btn-sm" onClick={load}>
              Retry
            </button>
          </div>
        ) : null}

        {data ? (
          <>
            {data.truncated ? <div className="lpa-note" role="status" style={{ marginBottom: 12 }}>
              This summary is limited to 5,000 groups. Narrow the time period to see more detail.
            </div> : null}
            <section className="lpa-card" aria-label="Credits used">
              <div className="lpa-meter-head">
                <strong>
                  {allowance > 0 ? `${formatCredits(used, numberLocale)} of ${formatCredits(allowance, numberLocale)}` : formatCredits(used, numberLocale)}
                </strong>
                <span className="lpa-muted">
                  {allowance > 0 && share !== null ? `credits used · ${Math.round(share * 100)}%` : `credits used ${period === "month" ? "this month" : "in the last 30 days"}`}
                </span>
                <span className="lpa-muted" style={{ marginLeft: "auto" }}>
                  {data.totals.events.toLocaleString("en-US")} recorded events · 1 credit = $0.01
                </span>
              </div>
              {data.totals.unpriced_events > 0 ? <div className="lpa-note" role="status" style={{ marginTop: 10 }}>
                {data.totals.unpriced_events.toLocaleString("en-US")} unpriced events · recorded, not charged
              </div> : null}
              {isUsageEmpty(data) ? (
                <div className="lpa-empty" style={{ marginTop: 14 }}>
                  No usage recorded in this period yet.
                </div>
              ) : (
                <>
                  <div className="lpa-meter" role="img" aria-label="Credits used by category">
                    {cats
                      .filter((c) => c.cost_credits > 0)
                      .map((c, index) => {
                        const base = allowance > 0 ? Math.max(allowance, used) : Math.max(1, used);
                        return (
                          <span
                            key={c.key}
                            title={`${c.label}: ${c.cost_credits.toLocaleString("en-US")} credits`}
                            style={{ width: `${(c.cost_credits / base) * 100}%`, background: BOT_COLORS[index % BOT_COLORS.length]?.hex }}
                          />
                        );
                      })}
                  </div>
                  <div className="lpa-legend">
                    {cats
                      .filter((c) => c.cost_credits > 0)
                      .map((c, index) => (
                        <span key={c.key}>
                          <i style={{ background: BOT_COLORS[index % BOT_COLORS.length]?.hex }} />
                          {c.label} <b>{c.cost_credits.toLocaleString("en-US")}</b>
                        </span>
                      ))}
                  </div>
                </>
              )}
              <p className="lpa-note" style={{ marginTop: 12 }}>
                {forecast ?? (plan?.plan ? `Your ${plan.plan.name} plan includes ${formatCredits(allowance, numberLocale)} credits each month.` : "No plan allowance is set for this Space.")}
              </p>
            </section>

            <UsageWindowSection windows={data.window_usage.windows} locale={numberLocale} />

            <div className="lpa-grid lpa-grid-12">
              <section className="lpa-card" aria-labelledby="lpa-days-title">
                <strong id="lpa-days-title" className="lpa-card-title">
                  Last 14 days
                </strong>
                {days.every((d) => d.credits === 0) ? (
                  <div className="lpa-empty" style={{ marginTop: 14 }}>
                    No credits used in the last 14 days.
                  </div>
                ) : (
                  <>
                    <div className="lpa-days" role="img" aria-label="Credits per day, last 14 days">
                      {days.map((d, index) => (
                        <span
                          key={d.day}
                          className={index === days.length - 1 ? "is-today" : undefined}
                          title={`${d.day}: ${d.credits} credits`}
                          style={{ height: `${Math.max(2, (d.credits / dayMax) * 100)}%` }}
                        />
                      ))}
                    </div>
                    <div className="lpa-days-axis">
                      <span>{days[0] ? shortDate(days[0].day) : ""}</span>
                      <span>today</span>
                    </div>
                  </>
                )}
                {busiest ? (
                  <p className="lpa-note" style={{ marginTop: 10 }}>
                    Busiest: {new Date(`${busiest.day}T00:00:00Z`).toLocaleDateString([], { weekday: "long", timeZone: "UTC" })}, {busiest.credits.toLocaleString("en-US")} credits.
                  </p>
                ) : null}
              </section>

              <section className="lpa-card" aria-labelledby="lpa-payers-title">
                <strong id="lpa-payers-title" className="lpa-card-title">
                  Who paid for what
                </strong>
                <p className="lpa-card-sub">In group chats the person who asks pays. Guests from other businesses pay from their own plan.</p>
                {payers.length === 0 ? (
                  <div className="lpa-empty" style={{ marginTop: 12 }}>
                    No paid usage in this period.
                  </div>
                ) : (
                  <div style={{ marginTop: 8 }}>
                    {payers.map(([key, v], index) => {
                      const meta = PAYER_LABELS[key] ?? { label: key.replaceAll("_", " "), sub: "Recorded payer" };
                      return (
                        <div key={key} className="lpa-pay-row">
                          <span className="lpa-av" aria-hidden="true" style={{ width: 28, height: 28, fontSize: 12, background: BOT_COLORS[index % BOT_COLORS.length]?.hex }}>
                            {meta.label.charAt(0).toUpperCase()}
                          </span>
                          <span className="lpa-rowtext">
                            <strong>{meta.label}</strong>
                            <span>
                              {meta.sub} · {v.events.toLocaleString("en-US")} events
                            </span>
                          </span>
                          <strong>{v.cost_credits.toLocaleString("en-US")}</strong>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            <section className="lpa-card" aria-labelledby="lpa-limits-title">
              <div className="lpa-card-head" style={{ marginBottom: 4 }}>
                <strong id="lpa-limits-title" className="lpa-card-title">
                  Limits
                </strong>
              </div>
              <div className="lpa-check-row">
                <span className="lpa-rowtext">
                  <strong>Plan windows</strong>
                  <span>
                    {plan?.plan
                      ? `Up to ${formatCredits(plan.plan.window_credits.per5h, numberLocale)} per 5 hours, ${formatCredits(plan.plan.window_credits.perDay, numberLocale)} per day and ${formatCredits(plan.plan.window_credits.perWeek, numberLocale)} per week.`
                      : "Plan windows appear once this Space has a plan."}
                  </span>
                </span>
                <Link className="lpa-btn lpa-btn-sm" href={`/p/${product.slug}/plan`}>
                  Plan
                </Link>
              </div>
              <div className="lpa-check-row">
                <span className="lpa-rowtext">
                  <strong>Per-bot daily caps</strong>
                  <span>Each bot has its own daily spend cap in its settings, under Budget and limits.</span>
                </span>
                <Link className="lpa-btn lpa-btn-sm" href={`/p/${product.slug}/bots`}>
                  Bots
                </Link>
              </div>
            </section>

            {data.by_model.length > 0 ? (
              <details className="lpa-more">
                <summary>Top models</summary>
                <div className="lpa-more-body">
                  <div className="lpa-table-head" style={{ gridTemplateColumns: "minmax(0,1fr) 90px 90px" }}>
                    <span>MODEL</span>
                    <span className="lpa-r">TOKENS</span>
                    <span className="lpa-r">CREDITS</span>
                  </div>
                  <div>
                    {data.by_model.slice(0, 10).map((m) => (
                      <div key={m.model_id} className="lpa-table-row" style={{ gridTemplateColumns: "minmax(0,1fr) 90px 90px" }}>
                        <span className="lpa-code" style={{ color: "#17181c" }}>
                          {m.model_id}
                        </span>
                        <span className="lpa-r">{formatTokens(m.tokens)}</span>
                        <span className="lpa-r">{m.cost_credits.toLocaleString("en-US")}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            ) : null}
            {Object.keys(data.by_project).length > 0 ? <details className="lpa-more">
              <summary>Usage by bot</summary>
              <div className="lpa-more-body">
                {Object.entries(data.by_project).sort((a, b) => b[1].cost_credits - a[1].cost_credits).slice(0, 50).map(([id, value]) => (
                  <div key={id} className="lpa-table-row" style={{ gridTemplateColumns: "minmax(0,1fr) 90px 90px" }}>
                    <span>{usageRowName("Bot", id, names)}</span><span className="lpa-r">{value.events.toLocaleString("en-US")} events</span>
                    <span className="lpa-r">{value.cost_credits.toLocaleString("en-US")}</span>
                  </div>
                ))}
              </div>
            </details> : null}
            {Object.keys(data.by_chat).length > 0 || Object.keys(data.by_payer_id).length > 0 ? <details className="lpa-more">
              <summary>Usage by chat and payer</summary>
              <div className="lpa-more-body">
                {Object.entries(data.by_chat).sort((a, b) => b[1].cost_credits - a[1].cost_credits).slice(0, 50).map(([id, value]) => (
                  <div key={`chat:${id}`} className="lpa-table-row" style={{ gridTemplateColumns: "minmax(0,1fr) 90px 90px" }}>
                    <span>{usageRowName("Chat", id, names)}</span><span className="lpa-r">{value.events.toLocaleString("en-US")} events</span>
                    <span className="lpa-r">{value.cost_credits.toLocaleString("en-US")}</span>
                  </div>
                ))}
                {Object.entries(data.by_payer_id).sort((a, b) => b[1].cost_credits - a[1].cost_credits).slice(0, 50).map(([id, value]) => (
                  <div key={`payer:${id}`} className="lpa-table-row" style={{ gridTemplateColumns: "minmax(0,1fr) 90px 90px" }}>
                    <span>Paid by {usageRowName("Account", id, names)}</span><span className="lpa-r">{value.events.toLocaleString("en-US")} events</span>
                    <span className="lpa-r">{value.cost_credits.toLocaleString("en-US")}</span>
                  </div>
                ))}
              </div>
            </details> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
