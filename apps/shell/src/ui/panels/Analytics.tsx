"use client";

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { botAccent } from "../avatar";
import { saveText } from "../chat/cards";
import { Bar, Failed, Loading, Menu, More, PanelHead, Segment } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { WeekNumbers, useAnalytics, type Period } from "./work/board";
import { chartColors } from "./work/crew";
import { duration, shortDate } from "./work/format";
import { Big, Bigs, Blank, Columns, Fact, Face, Legend, Split, Sub, Table, nameOf, tint } from "./work/parts";
import { analyticsCsv, botKey, buckets, percent } from "./work/trend";

const PERIODS: ReadonlyArray<{ value: Period; label: string }> = [{ value: "7d", label: "7 days" }, { value: "14d", label: "14 days" }, { value: "30d", label: "30 days" }, { value: "90d", label: "90 days" }];
const TRIGGERS: Record<string, string> = { daily_check: "Daily check" };

export default function Analytics({ spaceId, session, small, rest }: PanelProps) {
  const { botById, spaceBot, go } = useShell();
  const [period, setPeriod] = React.useState<Period>("14d");
  const [problems, setProblems] = React.useState(rest[0] === "problems");
  const [by, setBy] = React.useState<"runs" | "credits">("runs");
  const { data, error, reload } = useAnalytics({ spaceId, session }, small ? "7d" : period);
  if (small) return <><PanelHead title="This week" /><WeekNumbers spaceId={spaceId} session={session} short /></>;

  const head = <PanelHead title="Analytics"><div style={{ display: "flex", alignItems: "center", minWidth: 0, maxWidth: "100%" }}><Segment label="What to show" value={problems ? "problems" : period} options={[...PERIODS, { value: "problems" as const, label: "Problems" }]} onChange={(next) => { if (next === "problems") setProblems(true); else { setProblems(false); setPeriod(next); } }} />
    <Menu label="More" items={[{ label: "Save as a spreadsheet", icon: "download", disabled: !data, onSelect: () => { if (data) saveText(`naelao-analytics-${data.window_days}-days.csv`, analyticsCsv(data, named), "text/csv;charset=utf-8"); } }, { label: "Credits and usage", icon: "gauge", onSelect: () => go("usage") }]} /></div></PanelHead>;
  const botOf = (id: string | null) => id === null ? spaceBot ?? undefined : botById(id);
  function named(id: string | null, name: string) { const bot = botOf(id); return bot ? nameOf(bot) : id === null ? "Space bot" : name; }
  if (error) return <>{head}<div style={{ marginTop: 14 }}><Failed onRetry={() => void reload()}>The numbers did not load. {error}</Failed></div></>;
  if (!data) return <>{head}<div style={{ marginTop: 14 }}><Loading /></div></>;

  const { runs, autonomy, credits, decisions, safety, reliability, heartbeats } = data;
  const bots = [...data.bots].sort((a, b) => b.credits - a.credits || b.runs - a.runs).map((item) => ({ ...item, key: botKey(item.bot_id), label: named(item.bot_id, item.name) }));
  const colors = chartColors(bots.map((item) => ({ id: item.key, color: item.bot_id ? botAccent(item.bot_id, botById(item.bot_id)?.avatar_key).name : "slate" })));
  const time = buckets(data.daily), weekly = data.daily.length > 31, most = Math.max(1, ...bots.map((item) => item.credits));
  const more = (value: number | null) => value === null ? null : value === 0 ? "Same as before" : `${Math.abs(value)}% ${value > 0 ? "more" : "less"} than before`;

  if (problems) return (
    <>{head}
      <Bigs>
        <Big value={runs.failed.toLocaleString(dateLocale())} label="Runs failed" note={`Of ${runs.total.toLocaleString(dateLocale())} in ${data.window_days} days`} tone={runs.failed ? "warn" : undefined} />
        <Big value={safety.runs_recovered.toLocaleString(dateLocale())} label="Fixed themselves" note="Tried again and finished" />
        <Big value={safety.runs_failed_for_good.toLocaleString(dateLocale())} label="Failed for good" note={safety.runs_failed_for_good ? "Open them to see why" : "None"} onOpen={() => go("sessions")} />
      </Bigs>
      <Sub title="What was stopped" />
      <div className="n-rows">
        <Fact label="Steps a rule stopped" value={safety.actions_blocked.toLocaleString(dateLocale())} />
        <Fact label="Bots you paused" value={safety.paused_by_you.toLocaleString(dateLocale())} />
        {safety.sign_ins_expired === null ? null : <Fact label="App sign-ins that expired" value={safety.sign_ins_expired ? <button type="button" className="n-link" onClick={() => go("connectors")}>{safety.sign_ins_expired}</button> : "0"} />}
        <Fact label="Usual time to finish" value={duration(reliability.avg_completion_duration_ms)} />
      </div>
      {bots.some((item) => item.failed) ? <><Sub title="Failed runs by bot" /><div className="n-rows">{bots.filter((item) => item.failed).sort((a, b) => b.failed - a.failed).map((item) => <Fact key={item.key} label={item.label} value={`${item.failed} of ${item.runs}`} />)}</div></> : null}
      <div style={{ marginTop: 14 }}><More title="Details"><div className="n-rows">
        <Fact label="Runs that got going again" value={percent(reliability.recovery_rate)} />
        <Fact label="Same change made twice in a run" value={reliability.repeated_mutation_calls.toLocaleString(dateLocale())} />
        <Fact label="Background checks that got work done" value={heartbeats.completed_with_work.toLocaleString(dateLocale())} />
        <Fact label="Background checks that failed" value={heartbeats.failed.toLocaleString(dateLocale())} />
        {heartbeats.by_trigger.filter((item) => item.failed).map((item) => <Fact key={item.trigger} label={`Failed: ${TRIGGERS[item.trigger] ?? item.trigger.replace(/[_-]+/g, " ")}`} value={item.failed} />)}
        <Fact label="Tokens used" value={data.tokens_used.toLocaleString(dateLocale())} />
        <Fact label="Bots" value={data.structure.projects.toLocaleString(dateLocale())} /><Fact label="Sessions" value={data.structure.threads.toLocaleString(dateLocale())} />
      </div>{safety.recorded_since ? <span className="n-grey n-small">Counted since {shortDate(safety.recorded_since)}.</span> : null}</More></div>
    </>);

  if (!runs.total && !credits.used) return <>{head}<Blank title="No results yet">When bots start working, you see here how much they did, what it cost and how often they needed you.</Blank></>;
  return (
    <>{head}
      <Bigs>
        <Big value={runs.total.toLocaleString(dateLocale())} label="Runs" note={more(runs.vs_prior_period) ?? `${runs.completed} finished`} />
        <Big value={percent(autonomy.completion_without_approval_rate)} label="Done without help" note={`${autonomy.completed_without_approval} finished alone`} />
        <Big value={credits.used.toLocaleString(dateLocale())} label="Credits" note={more(credits.vs_prior_period)} onOpen={() => go("usage")} />
        <Big value={autonomy.approval_requests.toLocaleString(dateLocale())} label="Asked you" note={decisions?.pending ? `${decisions.pending} still waiting` : "Times a bot stopped to ask"} tone={decisions?.pending ? "warn" : undefined} onOpen={() => go("approvals")} />
      </Bigs>
      <Sub title={weekly ? "Week by week" : "Day by day"}><Segment label="Count" value={by} onChange={setBy} options={[{ value: "runs", label: "Runs" }, { value: "credits", label: "Credits" }]} /></Sub>
      <Columns height={170} label={`${by === "runs" ? "Runs" : "Credits"} per ${weekly ? "week" : "day"}: ${time.map((item) => `${item.label}: ${item[by]}`).join(", ")}`}
        items={time.map((item) => ({ key: item.day, label: item.label, value: item[by], title: `${shortDate(item.day, true)}: ${item.runs} runs, ${item.credits} credits`, parts: bots.map((bot) => ({ id: bot.key, color: colors.get(bot.key) ?? "slate", value: item.byBot.get(bot.key)?.[by] ?? 0 })).filter((part) => part.value > 0) }))} />
      {bots.length > 1 ? <div style={{ marginTop: 10 }}><Legend items={bots.slice(0, 8).map((item) => ({ id: item.key, label: item.label, color: colors.get(item.key) ?? "slate" }))} /></div> : null}
      {bots.length ? <><Sub title="By bot">Went well</Sub><div>{bots.map((item) => (
        <div key={item.key} title={`${item.runs} runs, ${item.failed} failed`} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 42 }}>
          <Face bot={botOf(item.bot_id)} name={item.label} size={24} /><span style={{ flex: "0 1 90px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.label}</span>
          <span style={{ flex: "1 1 60px" }}><Bar value={item.credits / most * 100} color={tint(colors.get(item.key) ?? "slate")} /></span>
          <span style={{ whiteSpace: "nowrap" }}>{item.credits.toLocaleString(dateLocale())} <span className="n-grey">credits</span></span><span className="n-grey" style={{ flex: "0 0 40px", textAlign: "end" }}>{percent(item.success_rate)}</span>
        </div>))}</div></> : null}
      <Sub title="Your decisions" />
      {decisions ? <>{decisions.approved + decisions.declined + decisions.expired ? <Split label={`${decisions.approved} approved, ${decisions.declined} skipped, ${decisions.expired} expired`} whole={decisions.approved + decisions.declined + decisions.expired} parts={[{ id: "yes", color: "green", value: decisions.approved, title: "Approved" }, { id: "no", color: "orange", value: decisions.declined, title: "Skipped" }, { id: "late", color: "slate", value: decisions.expired, title: "Expired" }]} /> : null}
        <div style={{ marginTop: 6 }}><Fact dot={tint("green")} label="Approved" value={decisions.approved} /><Fact dot={tint("orange")} label="Skipped" value={decisions.declined} /><Fact dot={tint("slate")} label="Ran out of time" value={decisions.expired} /><Fact label="How fast you usually answer" value={duration(decisions.median_answer_ms)} /></div></>
        : <div><Fact label="Waited for you" value={autonomy.approval_interrupted_runs} /><Fact label="Finished after your yes" value={autonomy.completed_with_approval} /></div>}
      <div style={{ marginTop: 14 }}><More title="The same as a table"><Table head={[weekly ? "Week from" : "Day", "Runs", "Credits"]} rows={time.map((item) => [shortDate(item.day, true), item.runs.toLocaleString(dateLocale()), item.credits.toLocaleString(dateLocale())])} /></More></div>
    </>
  );
}
