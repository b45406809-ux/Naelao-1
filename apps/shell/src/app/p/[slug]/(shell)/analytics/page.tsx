"use client";

// Analytics — rebuilt from the Live plan boards LPAnalytics (desktop) and MAnalytics (phone):
// period chips, a weekly column chart, a funnel card and the "bot share of work" table.
//
// Every number comes from GET /agent-analytics, a pure-aggregate rollup safe for any Space
// member to read (never a raw run, session id or summary text). Naelao does not track "hours
// saved" or sales leads, so the column chart counts finished runs and the funnel follows a
// request from start to done without help. The older detail cards (delegated work, recovery
// and safety, background activity) stay available under "More detail".

import * as React from "react";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { getSpaceAnalytics, type SpaceAnalytics } from "@/lib/api";
import { normalizeSpaceAnalytics } from "@/lib/analytics-normalize";
import { usePresentationProfile } from "@/lib/presentation-profile";
import { botColor, initialOf } from "@/lib/bot-color";
import "@/app/live-admin.css";

type Window = "7d" | "30d" | "90d";

const WINDOWS: ReadonlyArray<{ key: Window; label: string }> = [
  { key: "7d", label: "This week" },
  { key: "30d", label: "Last 30 days" },
  { key: "90d", label: "Quarter" },
];

interface Column {
  key: string;
  label: string;
  value: number;
  title: string;
}

/** Days for a short window, ISO-ish weeks (Monday start) for longer ones. */
function columns(data: SpaceAnalytics): Column[] {
  if (data.window_days <= 7) {
    return data.daily.map((d) => {
      const date = new Date(`${d.day}T00:00:00`);
      return {
        key: d.day,
        label: Number.isNaN(date.getTime()) ? d.day.slice(5) : date.toLocaleDateString([], { weekday: "short" }),
        value: d.runs,
        title: `${d.day}: ${d.runs} runs, ${d.credits} credits`,
      };
    });
  }
  const weeks = new Map<string, { runs: number; credits: number; start: Date }>();
  for (const d of data.daily) {
    const date = new Date(`${d.day}T00:00:00`);
    if (Number.isNaN(date.getTime())) continue;
    const monday = new Date(date);
    monday.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    const key = monday.toISOString().slice(0, 10);
    const week = weeks.get(key) ?? { runs: 0, credits: 0, start: monday };
    week.runs += d.runs;
    week.credits += d.credits;
    weeks.set(key, week);
  }
  return [...weeks.entries()].map(([key, week]) => ({
    key,
    label: week.start.toLocaleDateString([], { day: "numeric", month: "short" }),
    value: week.runs,
    title: `Week of ${key}: ${week.runs} runs, ${week.credits} credits`,
  }));
}

function pctOf(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

function trend(n: number | null): string | null {
  if (n === null) return null;
  if (n === 0) return "Same as the period before";
  return `${n > 0 ? "Up" : "Down"} ${Math.abs(n)}% on the period before`;
}

export default function AnalyticsPage() {
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const presentation = usePresentationProfile();
  const [win, setWin] = React.useState<Window>("30d");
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

  React.useEffect(() => {
    load();
  }, [load]);

  const cols = data ? columns(data) : [];
  const maxCol = Math.max(1, ...cols.map((c) => c.value));
  const totalRuns = data ? Math.max(1, data.by_agent.reduce((sum, a) => sum + a.runs, 0)) : 1;

  const funnel = data
    ? [
        { label: "Asked to work", value: data.runs.total },
        { label: "Finished", value: data.runs.completed },
        { label: "Done without you", value: data.autonomy.completed_without_approval },
      ]
    : [];
  const funnelMax = Math.max(1, ...funnel.map((f) => f.value));
  const funnelAlpha = [0.85, 0.6, 0.35];

  return (
    <div className="lpa-page lpa-analytics">
      <div className="lpa-wrap">
        <header className="lpa-head">
          <h1>Analytics</h1>
          <span className="lpa-head-sub">What the crew did for the business</span>
          <div className="lpa-head-end">
            <div className="lpa-chips" role="group" aria-label="Time window">
              {WINDOWS.map((w) => (
                <button key={w.key} type="button" className="lpa-chip" aria-pressed={win === w.key} onClick={() => setWin(w.key)}>
                  {w.label}
                </button>
              ))}
            </div>
          </div>
        </header>

        {loading && !data ? (
          <p className="lpa-status" role="status">
            Loading…
          </p>
        ) : null}
        {error ? (
          <div className="lpa-alert" role="alert">
            Couldn't load analytics.
            <button type="button" className="lpa-btn lpa-btn-sm" onClick={load}>
              Retry
            </button>
          </div>
        ) : null}

        {data ? (
          <>
            <div className="lpa-grid lpa-grid-12">
              <section className="lpa-card" aria-labelledby="lpa-runs-title">
                <strong id="lpa-runs-title" className="lpa-card-title">
                  {data.window_days <= 7 ? "Work finished per day" : "Work finished per week"}
                </strong>
                <p className="lpa-card-sub">
                  {trend(data.runs.vs_prior_period) ?? `${data.runs.total.toLocaleString()} runs in the last ${data.window_days} days`}
                </p>
                {cols.every((c) => c.value === 0) ? (
                  <div className="lpa-empty" style={{ marginTop: 14, minHeight: 200 }}>
                    No runs in this window yet. Bars appear as your bots finish work.
                  </div>
                ) : (
                  <div className="lpa-cols" role="img" aria-label={`Runs per ${data.window_days <= 7 ? "day" : "week"}`}>
                    {cols.map((c, index) => (
                      <span key={c.key} className={`lpa-col${index === cols.length - 1 ? " is-last" : ""}`} title={c.title}>
                        <span className="lpa-col-val">{c.value}</span>
                        <span className="lpa-col-bar" style={{ height: `${Math.max(2, (c.value / maxCol) * 160)}px` }} />
                        <span className="lpa-col-lbl">{c.label}</span>
                      </span>
                    ))}
                  </div>
                )}
              </section>

              <section className="lpa-card" aria-labelledby="lpa-funnel-title">
                <strong id="lpa-funnel-title" className="lpa-card-title">
                  From ask to done
                </strong>
                <p className="lpa-card-sub" style={{ marginBottom: 14 }}>
                  {data.autonomy.completion_without_approval_rate === null
                    ? "How far each request got in this window"
                    : `${pctOf(data.autonomy.completion_without_approval_rate)} of finished work needed no approval from you`}
                </p>
                {data.runs.total === 0 ? (
                  <div className="lpa-empty">Nothing was asked in this window yet.</div>
                ) : (
                  <div className="lpa-funnel">
                    {funnel.map((f, index) => (
                      <div key={f.label} className="lpa-funnel-row">
                        <span>{f.label}</span>
                        <span
                          className="lpa-funnel-bar"
                          style={{
                            width: `${Math.max(8, (f.value / funnelMax) * 90)}%`,
                            background: `rgba(33,71,201,${funnelAlpha[index] ?? 0.2})`,
                            color: index < 2 ? "#fff" : "#17181c",
                          }}
                        >
                          {f.value.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <p style={{ margin: "16px 0 0", fontSize: 13 }}>
                  <strong>{data.credits.used.toLocaleString()} credits</strong> used for this work
                  {data.runs.failed > 0 ? `, ${data.runs.failed} run${data.runs.failed === 1 ? "" : "s"} failed` : ""}.
                </p>
              </section>
            </div>

            <section className="lpa-card" aria-label="Bot share of work">
              <div className="lpa-table-head lpa-share-cols" role="row">
                <span role="columnheader">BOT</span>
                <span role="columnheader">SHARE OF WORK</span>
                <span role="columnheader" className="lpa-r">
                  RUNS
                </span>
                <span role="columnheader" className="lpa-r">
                  CREDITS
                </span>
                <span role="columnheader" className="lpa-r">
                  SUCCESS
                </span>
              </div>
              {data.by_agent.length === 0 ? (
                <div className="lpa-empty">No bot ran in this window.</div>
              ) : (
                data.by_agent.map((a, index) => {
                  const name = presentation.isDetailVisible("identifiers") ? a.agent_id : `Assistant ${index + 1}`;
                  const color = botColor(a.agent_id);
                  return (
                    <div key={a.agent_id} className="lpa-table-row lpa-share-cols" role="row">
                      <span role="cell" className="lpa-who">
                        <span className="lpa-av" aria-hidden="true" style={{ width: 22, height: 22, fontSize: 10, background: color.hex }}>
                          {initialOf(name)}
                        </span>
                        <strong data-technical-detail="identifiers">{name}</strong>
                      </span>
                      <span role="cell" className="lpa-track">
                        <span style={{ width: `${Math.round((a.runs / totalRuns) * 100)}%`, background: color.hex }} />
                      </span>
                      <span role="cell" className="lpa-r">
                        {a.runs}
                      </span>
                      <span role="cell" className="lpa-r">
                        {a.credits}
                      </span>
                      <span role="cell" className="lpa-r lpa-muted">
                        {pctOf(a.success_rate)}
                      </span>
                    </div>
                  );
                })
              )}
              <p className="lpa-note" style={{ marginTop: 12 }}>
                Success = finished without failing. Credits are what each bot spent in this window.
              </p>
            </section>

            <details className="lpa-more">
              <summary>More detail</summary>
              <div className="lpa-more-body">
                <div className="lpa-grid lpa-grid-12">
                  <section className="lpa-card" aria-label="Delegated work">
                    <strong className="lpa-card-title">Delegated work</strong>
                    <p className="lpa-card-sub">Recorded approval events are the human-intervention signal.</p>
                    <Rows
                      rows={[
                        ["Completed without approval", `${data.autonomy.completed_without_approval} of ${data.autonomy.completed_without_approval + data.autonomy.completed_with_approval} tracked completions`, pctOf(data.autonomy.completion_without_approval_rate)],
                        ["Approval-interrupted runs", "Completed or failed runs that requested an approval", data.autonomy.approval_interrupted_runs.toLocaleString()],
                        ["Approval requests", "Human decisions requested in this period", data.autonomy.approval_requests.toLocaleString()],
                        ["Runs with durable IDs", "Used for reliable approval-to-run attribution", data.autonomy.tracked_runs.toLocaleString()],
                        ["Tokens used", "This period", data.tokens_used.toLocaleString()],
                      ]}
                    />
                    <p className="lpa-note">Browser challenges and ordinary clarification questions are not counted as approvals.</p>
                  </section>
                  <section className="lpa-card" aria-label="Recovery and safety">
                    <strong className="lpa-card-title">Recovery and safety</strong>
                    <Rows
                      rows={[
                        [
                          "Average completion time",
                          "Elapsed time for completed runs with timing data",
                          data.reliability.avg_completion_duration_ms === null
                            ? "—"
                            : data.reliability.avg_completion_duration_ms < 60_000
                              ? `${Math.max(1, Math.round(data.reliability.avg_completion_duration_ms / 1000))}s`
                              : `${(data.reliability.avg_completion_duration_ms / 60_000).toFixed(1)}m`,
                        ],
                        ["Recovered runs", "Browser page changes recovered by re-observing", data.reliability.recovered_runs.toLocaleString()],
                        ["Recovery rate", "Recovered runs among completed runs with timing data", pctOf(data.reliability.recovery_rate)],
                        ["Repeated mutating calls", "Same tool and parameters repeated within a run", data.reliability.repeated_mutation_calls.toLocaleString()],
                      ]}
                    />
                    <p className="lpa-note">
                      Repeated calls are a safety signal, not proof that an external duplicate occurred. Provider receipts and idempotency keys determine whether an effect was actually applied twice.
                    </p>
                  </section>
                </div>
                <section className="lpa-card" aria-label="Background activity">
                  <strong className="lpa-card-title">Background activity</strong>
                  <p className="lpa-card-sub">Heartbeats and scheduled wake-ups. A silent, work-free tick isn't logged.</p>
                  <Rows
                    rows={[
                      ["Wake-ups that completed real work", null, String(data.heartbeats.completed_with_work)],
                      ["Failed wake-ups", "A background run that hit an error before finishing.", String(data.heartbeats.failed)],
                      ...data.heartbeats.by_trigger.map((t): [string, string | null, string] => [t.trigger, null, `${t.failed} failed`]),
                      ["Projects", null, data.structure.projects.toLocaleString()],
                      ["Threads", null, data.structure.threads.toLocaleString()],
                    ]}
                  />
                </section>
              </div>
            </details>
          </>
        ) : null}
      </div>
    </div>
  );
}

function Rows({ rows }: { rows: Array<[string, string | null, string]> }) {
  return (
    <div style={{ margin: "8px 0" }}>
      {rows.map(([label, sub, value]) => (
        <div key={label} className="lpa-pay-row">
          <span className="lpa-rowtext">
            <strong>{label}</strong>
            {sub ? <span>{sub}</span> : null}
          </span>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}
