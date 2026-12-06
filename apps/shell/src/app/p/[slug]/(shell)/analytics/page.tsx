"use client";

// Analytics — mirrors apps/launchpad/src/index.html's #analytics-view (KPI cards, a bar chart,
// a per-agent usage table) with real data instead of the mockup's hardcoded numbers, plus the
// piece the mockup doesn't have at all: heartbeat/scheduled wake-up activity, since the assistant
// can do real work while nobody's looking and that was previously invisible anywhere in the shell.
//
// Every number here comes from GET /agent-analytics, a pure-aggregate rollup safe for any
// business member to read (see that route's own header on the spaces worker) — never a raw run,
// session id, or summary text, unlike the builder-only agent-activity/agent-diagnostics views.

import * as React from "react";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { getSpaceAnalytics, type SpaceAnalytics } from "@/lib/api";
import { normalizeSpaceAnalytics } from "@/lib/analytics-normalize";
import { usePresentationProfile } from "@/lib/presentation-profile";
import { botColor } from "@/lib/bot-color";
import { LiveBotAvatar, LiveCard, LiveChips, LivePage, LivePageHeader, LivePill, LiveProgress, LiveStat } from "@/components/live/LivePage";
import "@/app/live-pages-ws-admin.css";

type Window = "7d" | "30d" | "90d";

const WINDOWS: ReadonlyArray<{ key: Window; label: string }> = [
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
];

function pct(n: number | null): string {
  if (n === null) return "";
  const sign = n > 0 ? "↑" : n < 0 ? "↓" : "→";
  return `${sign} ${Math.abs(n)}% vs prior period`;
}

export default function AnalyticsPage() {
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const presentation = usePresentationProfile();
  const [win, setWin] = React.useState<Window>("7d");
  const [data, setData] = React.useState<SpaceAnalytics | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);

  const load = React.useCallback(() => {
    if (!creds) return;
    setLoading(true);
    setError(false);
    getSpaceAnalytics(activeSpaceId, creds, win)
      .then((raw) => setData(normalizeSpaceAnalytics(raw)))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [creds, activeSpaceId, win]);

  React.useEffect(() => { load(); }, [load]);

  const maxCredits = data ? Math.max(1, ...data.daily.map((d) => d.credits)) : 1;

  const totalAgentCredits = data ? Math.max(1, data.by_agent.reduce((sum, a) => sum + a.credits, 0)) : 1;
  const pctOf = (rate: number | null) => (rate === null ? "—" : `${Math.round(rate * 100)}%`);

  return (
    <LivePage className="lp-analytics">
      <LivePageHeader
        title="Analytics"
        sub="Credit usage, agent runs, and background activity."
        actions={<LiveChips label="Time window" options={WINDOWS} value={win} onChange={setWin} />}
      />

      {loading && !data && <div className="lp-note" role="status">Loading…</div>}
      {error && (
        <div className="lp-alert" role="alert">
          Couldn't load analytics. <button type="button" className="lp-btn lp-btn-sm" onClick={load}>Retry</button>
        </div>
      )}

      {data && (
        <>
          <div className="lp-stats">
            <LiveStat
              label="Credits used"
              value={data.credits.used.toLocaleString()}
              note={data.credits.vs_prior_period !== null ? pct(data.credits.vs_prior_period) : `Last ${data.window_days} days`}
            />
            <LiveStat label="Agent runs" value={data.runs.total.toLocaleString()} note={`Across ${data.by_agent.length} agent${data.by_agent.length === 1 ? "" : "s"}`} />
            <LiveStat
              label="Success rate"
              value={pctOf(data.runs.success_rate)}
              note={`${data.runs.failed} failed of ${data.runs.total}`}
              tone={data.runs.failed > 0 ? "warn" : "good"}
            />
            <LiveStat label="Tokens used" value={data.tokens_used >= 1000 ? `${(data.tokens_used / 1000).toFixed(1)}k` : data.tokens_used} note="This period" />
          </div>

          <div className="lp-grid lp-grid-main">
            <LiveCard title="Credit usage per day" sub={`Last ${data.window_days} days`}>
              {data.daily.every((d) => d.credits === 0) ? (
                <div className="lp-empty">No activity yet in this window.</div>
              ) : (
                <>
                  <div className="lp-bars" style={{ height: 160 }}>
                    {data.daily.map((d) => (
                      <span
                        key={d.day}
                        title={`${d.day}: ${d.credits} credits, ${d.runs} runs`}
                        style={{ height: `${Math.max(2, (d.credits / maxCredits) * 100)}%`, opacity: d.credits > 0 ? 1 : 0.15 }}
                      />
                    ))}
                  </div>
                  <div className="lp-legend" style={{ justifyContent: "space-between", marginTop: 8 }}>
                    <span>{data.daily[0]?.day}</span>
                    <span>{data.daily[data.daily.length - 1]?.day}</span>
                  </div>
                </>
              )}
            </LiveCard>

            <LiveCard title="Delegated work" sub="Recorded approval events are the human-intervention signal">
              <div className="lp-list">
                <AnalyticsRow
                  label="Completed without approval"
                  sub={`${data.autonomy.completed_without_approval} of ${data.autonomy.completed_without_approval + data.autonomy.completed_with_approval} tracked completions`}
                  value={pctOf(data.autonomy.completion_without_approval_rate)}
                />
                <AnalyticsRow label="Approval-interrupted runs" sub="Completed or failed runs that requested an approval" value={data.autonomy.approval_interrupted_runs.toLocaleString()} />
                <AnalyticsRow label="Approval requests" sub="Human decisions requested in this period" value={data.autonomy.approval_requests.toLocaleString()} />
                <AnalyticsRow label="Runs with durable IDs" sub="Used for reliable approval-to-run attribution" value={data.autonomy.tracked_runs.toLocaleString()} technical />
              </div>
              <p className="lp-note" style={{ marginTop: 10 }}>Browser challenges and ordinary clarification questions are not counted as approvals.</p>
            </LiveCard>
          </div>

          <LiveCard title="Bot share of work" sub="Runs, credits and success rate for each agent in this window">
            {data.by_agent.length === 0 ? (
              <div className="lp-empty">No agent runs in this window.</div>
            ) : (
              <div className="lp-analytics-table" role="table" aria-label="Usage by agent">
                <div className="lp-table-head lp-analytics-cols" role="row">
                  <span role="columnheader">AGENT</span>
                  <span role="columnheader">SHARE OF CREDITS</span>
                  <span role="columnheader" className="lp-num">RUNS</span>
                  <span role="columnheader" className="lp-num">CREDITS</span>
                  <span role="columnheader" className="lp-num">SUCCESS</span>
                </div>
                {data.by_agent.map((a, index) => {
                  const name = presentation.isDetailVisible("identifiers") ? a.agent_id : `Assistant ${index + 1}`;
                  const color = botColor(a.agent_id);
                  return (
                    <div key={a.agent_id} className="lp-row lp-analytics-cols" role="row">
                      <span role="cell" className="lp-analytics-agent">
                        <LiveBotAvatar id={a.agent_id} name={name} size={28} />
                        <strong data-technical-detail="identifiers">{name}</strong>
                      </span>
                      <span role="cell"><LiveProgress value={a.credits / totalAgentCredits} color={color.hex} /></span>
                      <span role="cell" className="lp-num">{a.runs}</span>
                      <span role="cell" className="lp-num">{a.credits}</span>
                      <span role="cell" className="lp-num">
                        {a.success_rate !== null ? (
                          <LivePill tone={a.success_rate >= 0.95 ? "good" : a.success_rate >= 0.8 ? "warn" : "bad"}>{Math.round(a.success_rate * 100)}%</LivePill>
                        ) : "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </LiveCard>

          <div className="lp-grid lp-grid-2">
            <LiveCard title="Recovery and safety">
              <div className="lp-list">
                <AnalyticsRow
                  label="Average completion time"
                  sub="Elapsed time for completed runs with timing data"
                  value={data.reliability.avg_completion_duration_ms === null ? "—" : data.reliability.avg_completion_duration_ms < 60_000 ? `${Math.max(1, Math.round(data.reliability.avg_completion_duration_ms / 1000))}s` : `${(data.reliability.avg_completion_duration_ms / 60_000).toFixed(1)}m`}
                />
                <AnalyticsRow label="Recovered runs" sub="Browser page changes recovered by re-observing" value={data.reliability.recovered_runs.toLocaleString()} />
                <AnalyticsRow label="Recovery rate" sub="Recovered runs among completed runs with timing data" value={pctOf(data.reliability.recovery_rate)} />
                <AnalyticsRow label="Repeated mutating calls" sub="Same tool and parameters repeated within a run" value={data.reliability.repeated_mutation_calls.toLocaleString()} />
              </div>
              <p className="lp-note" style={{ marginTop: 10 }}>Repeated calls are a safety signal, not proof that an external duplicate occurred. Provider receipts and idempotency keys determine whether an effect was actually applied twice.</p>
            </LiveCard>

            <LiveCard title="Background activity" sub="Heartbeats and scheduled wake-ups">
              <div className="lp-list">
                <AnalyticsRow
                  label="Wake-ups that completed real work"
                  sub="A silent, work-free tick isn't logged — this only counts wake-ups that actually did something."
                  value={<LivePill tone="good">{data.heartbeats.completed_with_work}</LivePill>}
                />
                <AnalyticsRow
                  label="Failed wake-ups"
                  sub="A background run that hit an error before finishing."
                  value={<LivePill tone={data.heartbeats.failed > 0 ? "warn" : "good"}>{data.heartbeats.failed}</LivePill>}
                />
                {data.heartbeats.by_trigger.map((t) => (
                  <AnalyticsRow key={t.trigger} label={t.trigger} value={`${t.failed} failed`} />
                ))}
                <AnalyticsRow label="Projects" value={data.structure.projects.toLocaleString()} />
                <AnalyticsRow label="Threads" value={data.structure.threads.toLocaleString()} />
              </div>
            </LiveCard>
          </div>
        </>
      )}
    </LivePage>
  );
}

function AnalyticsRow({ label, sub, value, technical }: { label: React.ReactNode; sub?: React.ReactNode; value: React.ReactNode; technical?: boolean }) {
  return (
    <div className="lp-row" data-technical-detail={technical ? "identifiers" : undefined}>
      <span className="lp-row-text">
        <strong style={{ whiteSpace: "normal" }}>{label}</strong>
        {sub ? <span>{sub}</span> : null}
      </span>
      <span className="lp-row-end lp-analytics-value">{value}</span>
    </div>
  );
}
