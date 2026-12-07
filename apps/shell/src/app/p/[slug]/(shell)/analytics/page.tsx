"use client";

// Analytics — rebuilt from the V1 Analytics board: eyebrow + title with Export CSV, four stat
// cards, a runs-per-day column chart with a period switch and a table view, "Your decisions",
// "Credits by bot" bars and "Recovery and safety" rows.
//
// Every number comes from GET /agent-analytics, a pure-aggregate rollup safe for any Space
// member to read (never a raw run, session id or summary text): runs per day split by bot,
// per-bot totals, approve / decline / expiry counts with the median answer time, and the
// recovery and safety counts. What is not recorded (connector sign-in expiry) is left out
// instead of invented. Heartbeats, tokens and structure counts stay under "More detail".

import * as React from "react";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { getSpaceAnalytics, listAgentDefinitions, type AgentDefinitionSummary, type SpaceAnalytics } from "@/lib/api";
import { normalizeSpaceAnalytics } from "@/lib/analytics-normalize";
import { usePresentationProfile } from "@/lib/presentation-profile";
import { botColor, initialOf } from "@/lib/bot-color";
import "@/app/live-analytics.css";

type Window = "7d" | "14d" | "30d" | "90d";

const WINDOWS: ReadonlyArray<{ key: Window; label: string }> = [
  { key: "7d", label: "7 days" },
  { key: "14d", label: "14 days" },
  { key: "30d", label: "30 days" },
  { key: "90d", label: "90 days" },
];

interface Column {
  key: string;
  label: string;
  runs: number;
  credits: number;
  byBot: Map<string, number>;
}

const SPACE_ASSISTANT_KEY = "space-assistant";
const botKey = (id: string | null) => id ?? SPACE_ASSISTANT_KEY;

function addByBot(target: Map<string, number>, byBot: ReadonlyArray<{ bot_id: string | null; runs: number }>) {
  for (const b of byBot) target.set(botKey(b.bot_id), (target.get(botKey(b.bot_id)) ?? 0) + b.runs);
}

/** Days for 7 and 30 day windows, Monday-start weeks for 90 days (90 columns would be unreadable). */
function columns(data: SpaceAnalytics): Column[] {
  const days = [...data.daily].sort((a, b) => a.day.localeCompare(b.day));
  if (data.window_days <= 30) {
    return days.map((d) => {
      const date = new Date(`${d.day}T00:00:00`);
      return {
        key: d.day,
        label: Number.isNaN(date.getTime()) ? d.day.slice(8) : String(date.getDate()),
        runs: d.runs,
        credits: d.credits,
        byBot: (() => { const m = new Map<string, number>(); addByBot(m, d.by_bot); return m; })(),
      };
    });
  }
  const weeks = new Map<string, Column>();
  for (const d of days) {
    const date = new Date(`${d.day}T00:00:00`);
    if (Number.isNaN(date.getTime())) continue;
    const monday = new Date(date);
    monday.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    const key = monday.toISOString().slice(0, 10);
    const week = weeks.get(key) ?? {
      key,
      label: monday.toLocaleDateString([], { day: "numeric", month: "short" }),
      runs: 0,
      credits: 0,
      byBot: new Map<string, number>(),
    };
    addByBot(week.byBot, d.by_bot);
    week.runs += d.runs;
    week.credits += d.credits;
    weeks.set(key, week);
  }
  return [...weeks.values()];
}

/** A round axis top and step for the column chart (0, 10, 20, 30, 40 style). */
function axis(max: number): { top: number; step: number } {
  if (max <= 4) return { top: 4, step: 1 };
  const rough = max / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough) ?? 10 * mag;
  return { top: Math.ceil(max / step) * step, step };
}

function pct(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

function vsPrior(n: number | null, days: number): string | null {
  if (n === null) return null;
  if (n === 0) return `same as the previous ${days} days`;
  return `${n > 0 ? "+" : "−"}${Math.abs(n)}% vs previous ${days} days`;
}

function duration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export default function AnalyticsPage() {
  const creds = useSessionCredentials();
  const { activeSpaceId } = useActiveSpace();
  const presentation = usePresentationProfile();
  const [win, setWin] = React.useState<Window>("14d");
  const [data, setData] = React.useState<SpaceAnalytics | null>(null);
  const [agents, setAgents] = React.useState<AgentDefinitionSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [asTable, setAsTable] = React.useState(false);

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

  // Agent names turn the rollup's agent ids into the names people know. Optional: without them
  // the page falls back to "Assistant n" (or the id when identifiers are shown).
  React.useEffect(() => {
    if (!creds) return;
    let cancelled = false;
    listAgentDefinitions(activeSpaceId, creds)
      .then((items) => { if (!cancelled) setAgents(items); })
      .catch(() => { if (!cancelled) setAgents([]); });
    return () => { cancelled = true; };
  }, [creds, activeSpaceId]);

  const agentName = React.useCallback((agentId: string, index: number) => {
    const found = agents.find((a) => a.id === agentId || a.id === agentId.replace(/^[^:]*:/, ""));
    if (found?.name?.trim()) return found.name.trim();
    return presentation.isDetailVisible("identifiers") ? agentId : `Assistant ${index + 1}`;
  }, [agents, presentation]);

  const cols = data ? columns(data) : [];
  const maxRuns = Math.max(0, ...cols.map((c) => c.runs));
  const { top, step } = axis(maxRuns);
  // Per bot (project) from the server; older servers only send by_agent, named from definitions.
  const bots = data
    ? (data.bots.length
        ? [...data.bots].sort((a, b) => b.credits - a.credits || b.runs - a.runs).map((b) => ({ ...b, key: botKey(b.bot_id), color: botColor(botKey(b.bot_id)) }))
        : [...data.by_agent].sort((a, b) => b.credits - a.credits).map((a, index) => ({ ...a, bot_id: a.agent_id, key: a.agent_id, name: agentName(a.agent_id, index), color: botColor(a.agent_id) })))
    : [];
  const botByKey = new Map(bots.map((b) => [b.key, b]));
  const stackOrder = bots.map((b) => b.key);
  const maxCredits = Math.max(1, ...bots.map((b) => b.credits));
  const topBot = bots[0];

  function exportCsv() {
    if (!data) return;
    const lines: string[] = [];
    lines.push(`Naelao analytics,last ${data.window_days} days`);
    lines.push("");
    lines.push("Summary,Value");
    lines.push(`Runs,${data.runs.total}`);
    lines.push(`Completed,${data.runs.completed}`);
    lines.push(`Failed,${data.runs.failed}`);
    lines.push(`Completed without approval,${data.autonomy.completed_without_approval}`);
    lines.push(`Approval requests,${data.autonomy.approval_requests}`);
    lines.push(`Credits used,${data.credits.used}`);
    if (data.decisions) {
      lines.push(`Approved,${data.decisions.approved}`);
      lines.push(`Declined,${data.decisions.declined}`);
      lines.push(`Expired unanswered,${data.decisions.expired}`);
      lines.push(`Median answer time (s),${data.decisions.median_answer_ms === null ? "" : Math.round(data.decisions.median_answer_ms / 1000)}`);
    }
    lines.push(`Runs recovered,${data.safety.runs_recovered}`);
    lines.push(`Runs failed for good,${data.safety.runs_failed_for_good}`);
    lines.push(`Paused by you,${data.safety.paused_by_you}`);
    lines.push(`Actions a rule blocked,${data.safety.actions_blocked}`);
    lines.push(`Tokens used,${data.tokens_used}`);
    lines.push("");
    lines.push("Day,Runs,Credits");
    for (const d of [...data.daily].sort((a, b) => a.day.localeCompare(b.day))) lines.push(`${d.day},${d.runs},${d.credits}`);
    lines.push("");
    lines.push("Bot,Runs,Completed,Failed,Credits,Success rate");
    for (const b of bots) lines.push([csvCell(b.name), b.runs, b.completed, b.failed, b.credits, pct(b.success_rate)].join(","));
    const blob = new Blob([`${lines.join("\n")}\n`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `naelao-analytics-${data.window_days}d.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  const chartW = 600;
  const chartH = 180;
  const padL = 26;
  const padB = 22;
  const plotW = chartW - padL;
  const plotH = chartH - padB;
  const slot = cols.length ? plotW / cols.length : plotW;
  const barW = Math.max(2, Math.min(22, slot * 0.55));
  const ticks: number[] = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  const labelEvery = cols.length > 16 ? Math.ceil(cols.length / 15) : 1;

  return (
    <div className="lan-page">
      <div className="lan-wrap">
        <header className="lan-head">
          <div className="lan-head-text">
            <span className="lan-eyebrow">{data ? `Last ${data.window_days} days` : "Analytics"}</span>
            <h1>Analytics</h1>
          </div>
          <div className="lan-head-end">
            <button type="button" className="lan-btn" onClick={exportCsv} disabled={!data}>
              Export CSV
            </button>
          </div>
        </header>

        {loading && !data ? (
          <p className="lan-status" role="status">
            Loading…
          </p>
        ) : null}
        {error ? (
          <div className="lan-alert" role="alert">
            Couldn&apos;t load analytics.
            <button type="button" className="lan-btn lan-btn-sm" onClick={load}>
              Retry
            </button>
          </div>
        ) : null}

        {error && !data ? (
          // Keep the board's layout under the error: empty tiles and cards, no numbers.
          <>
            <div className="lan-stats" aria-hidden="true">
              {["Runs", "Done without help", "Credits", "Asked you"].map((label) => (
                <section key={label} className="lan-card lan-stat">
                  <span className="lan-stat-label">{label}</span>
                  <strong className="lan-stat-value">—</strong>
                  <span className="lan-stat-sub">Not loaded</span>
                </section>
              ))}
            </div>
            <div className="lan-skel-row" aria-hidden="true">
              <section className="lan-card lan-skel-card"><h2>Runs per day</h2><p className="lan-stat-sub">—</p></section>
              <section className="lan-card lan-skel-card"><h2>Your decisions</h2><p className="lan-stat-sub">—</p></section>
            </div>
            <div className="lan-skel-row" aria-hidden="true">
              <section className="lan-card lan-skel-card"><h2>Credits by bot</h2><p className="lan-stat-sub">—</p></section>
              <section className="lan-card lan-skel-card"><h2>Recovery and safety</h2><p className="lan-stat-sub">—</p></section>
            </div>
          </>
        ) : null}

        {data ? (
          <>
            <div className="lan-stats">
              <section className="lan-card lan-stat" aria-label="Runs">
                <span className="lan-stat-label">Runs</span>
                <strong className="lan-stat-value">{data.runs.total.toLocaleString()}</strong>
                <span className="lan-stat-sub">{vsPrior(data.runs.vs_prior_period, data.window_days) ?? `${data.runs.completed.toLocaleString()} finished`}</span>
              </section>
              <section className="lan-card lan-stat" aria-label="Done without help">
                <span className="lan-stat-label">Done without help</span>
                <strong className="lan-stat-value">{pct(data.autonomy.completion_without_approval_rate)}</strong>
                <span className="lan-stat-sub">
                  {data.autonomy.completed_without_approval.toLocaleString()} of{" "}
                  {(data.autonomy.completed_without_approval + data.autonomy.completed_with_approval).toLocaleString()}
                </span>
              </section>
              <section className="lan-card lan-stat" aria-label="Credits">
                <span className="lan-stat-label">Credits</span>
                <strong className="lan-stat-value">{data.credits.used.toLocaleString()}</strong>
                <span className="lan-stat-sub">avg {Math.round(data.credits.used / Math.max(1, data.window_days)).toLocaleString()} a day</span>
              </section>
              <section className="lan-card lan-stat" aria-label="Asked you">
                <span className="lan-stat-label">Asked you</span>
                <strong className="lan-stat-value lan-warn">{data.autonomy.approval_requests.toLocaleString()}</strong>
                <span className="lan-stat-sub">
                  {data.runs.total > 0 ? `${Math.round((data.autonomy.approval_interrupted_runs / data.runs.total) * 100)}% of runs` : "no runs yet"}
                </span>
              </section>
            </div>

            <div className="lan-row lan-row-top">
              <section className="lan-card lan-chart-card" aria-labelledby="lan-runs-title">
                <div className="lan-card-head">
                  <strong id="lan-runs-title" className="lan-card-title">
                    {data.window_days > 30 ? "Runs per week" : "Runs per day"}
                  </strong>
                  <div className="lan-seg" role="group" aria-label="Time window">
                    {WINDOWS.map((w) => (
                      <button key={w.key} type="button" aria-pressed={win === w.key} onClick={() => setWin(w.key)}>
                        {w.label}
                      </button>
                    ))}
                  </div>
                </div>
                {cols.length === 0 || maxRuns === 0 ? (
                  <div className="lan-empty lan-chart-empty">No runs in this window yet. Columns appear as your bots finish work.</div>
                ) : asTable ? (
                  <div className="lan-table-wrap">
                    <table className="lan-table">
                      <thead>
                        <tr>
                          <th scope="col">{data.window_days > 30 ? "Week of" : "Day"}</th>
                          <th scope="col" className="lan-r">Runs</th>
                          <th scope="col" className="lan-r">Credits</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cols.map((c) => (
                          <tr key={c.key}>
                            <td>{c.key}</td>
                            <td className="lan-r">{c.runs.toLocaleString()}</td>
                            <td className="lan-r">{c.credits.toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <svg
                    className="lan-chart"
                    viewBox={`0 0 ${chartW} ${chartH}`}
                    role="img"
                    aria-label={`Runs per ${data.window_days > 30 ? "week" : "day"}, highest ${maxRuns}`}
                  >
                    {ticks.map((t) => {
                      const y = plotH - (t / top) * (plotH - 10);
                      return (
                        <g key={t}>
                          <line x1={padL} x2={chartW} y1={y} y2={y} className="lan-grid" />
                          <text x={padL - 6} y={y + 3} className="lan-tick" textAnchor="end">
                            {t}
                          </text>
                        </g>
                      );
                    })}
                    {cols.map((c, index) => {
                      const h = (c.runs / top) * (plotH - 10);
                      const x = padL + index * slot + (slot - barW) / 2;
                      const isMax = c.runs === maxRuns;
                      // Stack each bot's runs bottom-up in the legend's order; any remainder
                      // (a bot outside the totals) uses the neutral bar colour.
                      let yCursor = plotH;
                      const segments = stackOrder
                        .filter((k) => (c.byBot.get(k) ?? 0) > 0)
                        .map((k) => {
                          const sh = ((c.byBot.get(k) ?? 0) / top) * (plotH - 10);
                          yCursor -= sh;
                          return { k, y: yCursor, h: sh };
                        });
                      const stacked = segments.reduce((sum, seg) => sum + seg.h, 0);
                      const breakdown = stackOrder.filter((k) => (c.byBot.get(k) ?? 0) > 0)
                        .map((k) => `${botByKey.get(k)?.name ?? "Bot"} ${c.byBot.get(k)}`).join(", ");
                      return (
                        <g key={c.key}>
                          <title>{`${c.key}: ${c.runs} runs, ${c.credits} credits${breakdown ? ` (${breakdown})` : ""}`}</title>
                          {h - stacked > 0.5 ? (
                            <rect x={x} y={plotH - h} width={barW} height={Math.max(2, h - stacked)} rx={2} className="lan-bar" />
                          ) : null}
                          {segments.map((seg) => (
                            <rect key={seg.k} x={x} y={seg.y} width={barW} height={Math.max(1, seg.h)} rx={2}
                              style={{ fill: botByKey.get(seg.k)?.color.hex }} />
                          ))}
                          {isMax ? (
                            <text x={x + barW / 2} y={plotH - h - 5} className="lan-bar-max" textAnchor="middle">
                              {c.runs}
                            </text>
                          ) : null}
                          {index % labelEvery === 0 ? (
                            <text x={x + barW / 2} y={chartH - 6} className="lan-tick" textAnchor="middle">
                              {c.label}
                            </text>
                          ) : null}
                        </g>
                      );
                    })}
                  </svg>
                )}
                <div className="lan-chart-foot">
                  {cols.length > 0 && maxRuns > 0 ? (
                    <button type="button" className="lan-link" onClick={() => setAsTable((v) => !v)}>
                      {asTable ? "Show as chart" : "Show as table"}
                    </button>
                  ) : <span />}
                  <span className="lan-legend">
                    {bots.slice(0, 5).map((b) => (
                      <span key={b.key} className="lan-legend-item">
                        <span className="lan-legend-dot" aria-hidden="true" style={{ background: b.color.hex }} />
                        {b.name}
                      </span>
                    ))}
                  </span>
                </div>
              </section>

              <section className="lan-card lan-decisions" aria-labelledby="lan-decisions-title">
                <strong id="lan-decisions-title" className="lan-card-title">
                  Your decisions
                </strong>
                <strong className="lan-big">{data.autonomy.approval_requests.toLocaleString()}</strong>
                <span className="lan-muted">times a bot asked you in the last {data.window_days} days</span>
                {data.decisions ? (
                  <>
                    <DecisionBar approved={data.decisions.approved} declined={data.decisions.declined} expired={data.decisions.expired} />
                    <div className="lan-lines">
                      <Line label="You approved" value={data.decisions.approved} dot="ok" />
                      <Line label="You declined" value={data.decisions.declined} dot="bad" />
                      <Line label="Expired before anyone answered" value={data.decisions.expired} dot="muted" />
                      {data.decisions.pending > 0 ? <Line label="Still waiting on you" value={data.decisions.pending} /> : null}
                      <Line label="Median answer time" value={duration(data.decisions.median_answer_ms)} />
                    </div>
                  </>
                ) : (
                  <div className="lan-lines">
                    <Line label="Runs that waited on you" value={data.autonomy.approval_interrupted_runs} />
                    <Line label="Finished after your approval" value={data.autonomy.completed_with_approval} />
                    <Line label="Finished without asking" value={data.autonomy.completed_without_approval} />
                  </div>
                )}
              </section>
            </div>

            <div className="lan-row lan-row-bottom">
              <section className="lan-card" aria-labelledby="lan-credits-title">
                <strong id="lan-credits-title" className="lan-card-title">
                  Credits by bot, last {data.window_days} days
                </strong>
                {bots.length === 0 ? (
                  <div className="lan-empty">No bot ran in this window.</div>
                ) : (
                  <div className="lan-bars">
                    {bots.map((b) => (
                      <div key={b.key} className="lan-bar-row">
                        <span className="lan-who">
                          <span className="lan-av" aria-hidden="true" style={{ background: b.color.hex }}>
                            {initialOf(b.name)}
                          </span>
                          <span data-technical-detail="identifiers">{b.name}</span>
                        </span>
                        <span className="lan-track">
                          <span style={{ width: `${Math.max(2, (b.credits / maxCredits) * 100)}%`, background: b.color.hex }} />
                        </span>
                        <span className="lan-bar-val">
                          {b.credits.toLocaleString()}
                          <span className="lan-muted"> · {b.runs.toLocaleString()} runs</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {topBot && data.credits.used > 0 ? (
                  <p className="lan-note">
                    {topBot.name} used {Math.round((topBot.credits / data.credits.used) * 100)}% of the credits
                    {topBot.success_rate !== null ? `, with ${pct(topBot.success_rate)} of its runs finishing without failing` : ""}.
                  </p>
                ) : null}
              </section>

              <section className="lan-card" aria-labelledby="lan-safety-title">
                <strong id="lan-safety-title" className="lan-card-title">
                  Recovery and safety
                </strong>
                <div className="lan-lines lan-lines-icons">
                  <Line icon="refresh" label="Runs retried and recovered" value={data.safety.runs_recovered} />
                  <Line icon="x" label="Runs that failed for good" value={data.safety.runs_failed_for_good} />
                  <Line icon="pause" label="Bots paused by you" value={data.safety.paused_by_you} />
                  <Line icon="shield" label="Actions a rule blocked" value={data.safety.actions_blocked} />
                  {data.safety.sign_ins_expired !== null ? <Line icon="alert" label="App sign-ins that expired" value={data.safety.sign_ins_expired} /> : null}
                  <Line icon="clock" label="Average time to finish" value={duration(data.reliability.avg_completion_duration_ms)} />
                </div>
                {data.safety.recorded_since ? (
                  <p className="lan-note">Pauses and blocked actions are counted from {new Date(data.safety.recorded_since.replace(" ", "T") + "Z").toLocaleDateString([], { day: "numeric", month: "short" })}.</p>
                ) : null}
              </section>
            </div>

            <details className="lan-more">
              <summary>More detail</summary>
              <div className="lan-card">
                <div className="lan-lines">
                  <Line label="Tokens used" value={data.tokens_used} />
                  <Line label="Repeated changing actions in a run" value={data.reliability.repeated_mutation_calls} />
                  <Line label="Background wake-ups that failed" value={data.heartbeats.failed} />
                  <Line label="Wake-ups that completed real work" value={data.heartbeats.completed_with_work} />
                  {data.heartbeats.by_trigger.map((t) => (
                    <Line key={t.trigger} label={`Failed wake-ups · ${t.trigger}`} value={t.failed} />
                  ))}
                  <Line label="Recovery rate" value={pct(data.reliability.recovery_rate)} />
                  <Line label="Projects" value={data.structure.projects} />
                  <Line label="Threads" value={data.structure.threads} />
                </div>
                <p className="lan-note">
                  Repeated calls are a safety signal, not proof that an external duplicate occurred. A silent, work-free background tick isn&apos;t logged.
                </p>
              </div>
            </details>
          </>
        ) : null}
      </div>
    </div>
  );
}

function DecisionBar({ approved, declined, expired }: { approved: number; declined: number; expired: number }) {
  const total = approved + declined + expired;
  if (total === 0) return null;
  return (
    <div className="lan-decision-bar" role="img" aria-label={`${approved} approved, ${declined} declined, ${expired} expired`}>
      {approved > 0 ? <span className="lan-dec-ok" style={{ flexGrow: approved }} /> : null}
      {declined > 0 ? <span className="lan-dec-bad" style={{ flexGrow: declined }} /> : null}
      {expired > 0 ? <span className="lan-dec-muted" style={{ flexGrow: expired }} /> : null}
    </div>
  );
}

function Line({ label, value, icon, dot }: { label: string; value: number | string; icon?: string; dot?: "ok" | "bad" | "muted" }) {
  return (
    <div className="lan-line">
      <span className="lan-line-label">
        {dot ? <span className={`lan-dot lan-dec-${dot}`} aria-hidden="true" /> : null}
        {icon ? <LineIcon name={icon} /> : null}
        {label}
      </span>
      <strong>{typeof value === "number" ? value.toLocaleString() : value}</strong>
    </div>
  );
}

/** Small stroke icons for the safety rows (no extra icon set needed). */
function LineIcon({ name }: { name: string }) {
  const common = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (name === "refresh") return <svg {...common}><path d="M3 12a9 9 0 0 1 15-6.7L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-15 6.7L3 16" /><path d="M3 21v-5h5" /></svg>;
  if (name === "shield") return <svg {...common}><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" /></svg>;
  if (name === "clock") return <ClockIcon />;
  if (name === "pause") return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M10 9v6" /><path d="M14 9v6" /></svg>;
  if (name === "alert") return <svg {...common}><path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10.3 3.9L2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>;
  return <svg {...common}><path d="M18 6L6 18" /><path d="M6 6l12 12" /></svg>;
}

function ClockIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}
