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
import { t } from "@/lib/i18n/screens/panels-a";

const PERIODS: ReadonlyArray<{ value: Period; days: number }> = [{ value: "7d", days: 7 }, { value: "14d", days: 14 }, { value: "30d", days: 30 }, { value: "90d", days: 90 }];

export default function Analytics({ spaceId, session, small, rest }: PanelProps) {
  const { botById, spaceBot, go } = useShell();
  const [period, setPeriod] = React.useState<Period>("14d");
  const [problems, setProblems] = React.useState(rest[0] === "problems");
  const [by, setBy] = React.useState<"runs" | "credits">("runs");
  const { data, error, reload } = useAnalytics({ spaceId, session }, small ? "7d" : period);
  if (small) return <><PanelHead title={t("panelsA.analytics.thisWeek")} /><WeekNumbers spaceId={spaceId} session={session} short /></>;

  const head = <PanelHead title={t("panelsA.analytics.title")}><div style={{ display: "flex", alignItems: "center", minWidth: 0, maxWidth: "100%" }}><Segment label={t("panelsA.analytics.whatToShow")} value={problems ? "problems" : period} options={[...PERIODS.map((item) => ({ value: item.value, label: t("panelsA.days", { count: item.days }) })), { value: "problems" as const, label: t("panelsA.activity.problems") }]} onChange={(next) => { if (next === "problems") setProblems(true); else { setProblems(false); setPeriod(next); } }} />
    <Menu label={t("panelsA.more")} items={[{ label: t("panelsA.analytics.save"), icon: "download", disabled: !data, onSelect: () => { if (data) saveText(`naelao-analytics-${data.window_days}-days.csv`, analyticsCsv(data, named), "text/csv;charset=utf-8"); } }, { label: t("panelsA.analytics.usage"), icon: "gauge", onSelect: () => go("usage") }]} /></div></PanelHead>;
  const botOf = (id: string | null) => id === null ? spaceBot ?? undefined : botById(id);
  function named(id: string | null, name: string) { const bot = botOf(id); return bot ? nameOf(bot) : id === null ? t("panelsA.spaceBot") : name; }
  if (error) return <>{head}<div style={{ marginTop: 14 }}><Failed onRetry={() => void reload()}>{t("panelsA.analytics.notLoaded", { error: String(error) })}</Failed></div></>;
  if (!data) return <>{head}<div style={{ marginTop: 14 }}><Loading /></div></>;

  const { runs, autonomy, credits, decisions, safety, reliability, heartbeats } = data;
  const bots = [...data.bots].sort((a, b) => b.credits - a.credits || b.runs - a.runs).map((item) => ({ ...item, key: botKey(item.bot_id), label: named(item.bot_id, item.name) }));
  const colors = chartColors(bots.map((item) => ({ id: item.key, color: item.bot_id ? botAccent(item.bot_id, botById(item.bot_id)?.avatar_key).name : "slate" })));
  const time = buckets(data.daily), weekly = data.daily.length > 31, most = Math.max(1, ...bots.map((item) => item.credits));
  const more = (value: number | null) => value === null ? null : value === 0 ? t("panelsA.analytics.same") : value > 0 ? t("panelsA.analytics.more", { percent: Math.abs(value) }) : t("panelsA.analytics.less", { percent: Math.abs(value) });

  if (problems) return (
    <>{head}
      <Bigs>
        <Big value={runs.failed.toLocaleString(dateLocale())} label={t("panelsA.analytics.runsFailed")} note={t("panelsA.analytics.ofRuns", { total: runs.total.toLocaleString(dateLocale()), count: data.window_days })} tone={runs.failed ? "warn" : undefined} />
        <Big value={safety.runs_recovered.toLocaleString(dateLocale())} label={t("panelsA.analytics.fixed")} note={t("panelsA.analytics.retried")} />
        <Big value={safety.runs_failed_for_good.toLocaleString(dateLocale())} label={t("panelsA.analytics.forGood")} note={safety.runs_failed_for_good ? t("panelsA.analytics.openWhy") : t("panelsA.analytics.none")} onOpen={() => go("sessions")} />
      </Bigs>
      <Sub title={t("panelsA.analytics.stopped")} />
      <div className="n-rows">
        <Fact label={t("panelsA.analytics.blocked")} value={safety.actions_blocked.toLocaleString(dateLocale())} />
        <Fact label={t("panelsA.analytics.paused")} value={safety.paused_by_you.toLocaleString(dateLocale())} />
        {safety.sign_ins_expired === null ? null : <Fact label={t("panelsA.analytics.signIns")} value={safety.sign_ins_expired ? <button type="button" className="n-link" onClick={() => go("connectors")}>{safety.sign_ins_expired}</button> : "0"} />}
        <Fact label={t("panelsA.analytics.usualTime")} value={duration(reliability.avg_completion_duration_ms)} />
      </div>
      {bots.some((item) => item.failed) ? <><Sub title={t("panelsA.analytics.failedByBot")} /><div className="n-rows">{bots.filter((item) => item.failed).sort((a, b) => b.failed - a.failed).map((item) => <Fact key={item.key} label={item.label} value={t("panelsA.ofTotal", { part: item.failed, whole: item.runs })} />)}</div></> : null}
      <div style={{ marginTop: 14 }}><More title={t("panelsA.analytics.details")}><div className="n-rows">
        <Fact label={t("panelsA.analytics.recovered")} value={percent(reliability.recovery_rate)} />
        <Fact label={t("panelsA.analytics.repeated")} value={reliability.repeated_mutation_calls.toLocaleString(dateLocale())} />
        <Fact label={t("panelsA.analytics.hbDone")} value={heartbeats.completed_with_work.toLocaleString(dateLocale())} />
        <Fact label={t("panelsA.analytics.hbFailed")} value={heartbeats.failed.toLocaleString(dateLocale())} />
        {heartbeats.by_trigger.filter((item) => item.failed).map((item) => <Fact key={item.trigger} label={t("panelsA.analytics.failedTrigger", { name: item.trigger === "daily_check" ? t("panelsA.analytics.dailyCheck") : item.trigger.replace(/[_-]+/g, " ") })} value={item.failed} />)}
        <Fact label={t("panelsA.analytics.tokens")} value={data.tokens_used.toLocaleString(dateLocale())} />
        <Fact label={t("panelsA.bots")} value={data.structure.projects.toLocaleString(dateLocale())} /><Fact label={t("panelsA.analytics.sessions")} value={data.structure.threads.toLocaleString(dateLocale())} />
      </div>{safety.recorded_since ? <span className="n-grey n-small">{t("panelsA.analytics.since", { date: shortDate(safety.recorded_since) })}</span> : null}</More></div>
    </>);

  if (!runs.total && !credits.used) return <>{head}<Blank title={t("panelsA.analytics.emptyTitle")}>{t("panelsA.analytics.empty")}</Blank></>;
  return (
    <>{head}
      <Bigs>
        <Big value={runs.total.toLocaleString(dateLocale())} label={t("panelsA.analytics.runs")} note={more(runs.vs_prior_period) ?? t("panelsA.analytics.finished", { count: runs.completed })} />
        <Big value={percent(autonomy.completion_without_approval_rate)} label={t("panelsA.analytics.noHelp")} note={t("panelsA.analytics.alone", { count: autonomy.completed_without_approval })} />
        <Big value={credits.used.toLocaleString(dateLocale())} label={t("panelsA.credits")} note={more(credits.vs_prior_period)} onOpen={() => go("usage")} />
        <Big value={autonomy.approval_requests.toLocaleString(dateLocale())} label={t("panelsA.analytics.asked")} note={decisions?.pending ? t("panelsA.analytics.waiting", { count: decisions.pending }) : t("panelsA.analytics.stoppedToAsk")} tone={decisions?.pending ? "warn" : undefined} onOpen={() => go("approvals")} />
      </Bigs>
      <Sub title={weekly ? t("panelsA.analytics.byWeek") : t("panelsA.analytics.byDay")}><Segment label={t("panelsA.analytics.count")} value={by} onChange={setBy} options={[{ value: "runs", label: t("panelsA.analytics.runs") }, { value: "credits", label: t("panelsA.credits") }]} /></Sub>
      <Columns height={170} label={t(by === "runs" ? weekly ? "panelsA.analytics.runsPerWeek" : "panelsA.analytics.runsPerDay" : weekly ? "panelsA.analytics.creditsPerWeek" : "panelsA.analytics.creditsPerDay", { list: time.map((item) => `${item.label}: ${item[by]}`).join(", ") })}
        items={time.map((item) => ({ key: item.day, label: item.label, value: item[by], title: t("panelsA.analytics.dayTitle", { date: shortDate(item.day, true), runs: item.runs, credits: item.credits }), parts: bots.map((bot) => ({ id: bot.key, color: colors.get(bot.key) ?? "slate", value: item.byBot.get(bot.key)?.[by] ?? 0 })).filter((part) => part.value > 0) }))} />
      {bots.length > 1 ? <div style={{ marginTop: 10 }}><Legend items={bots.slice(0, 8).map((item) => ({ id: item.key, label: item.label, color: colors.get(item.key) ?? "slate" }))} /></div> : null}
      {bots.length ? <><Sub title={t("panelsA.analytics.byBot")}>{t("panelsA.analytics.wentWell")}</Sub><div>{bots.map((item) => (
        <div key={item.key} title={t("panelsA.analytics.botTitle", { runs: item.runs, failed: item.failed })} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 42 }}>
          <Face bot={botOf(item.bot_id)} name={item.label} size={24} /><span style={{ flex: "0 1 90px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.label}</span>
          <span style={{ flex: "1 1 60px" }}><Bar value={item.credits / most * 100} color={tint(colors.get(item.key) ?? "slate")} /></span>
          <span style={{ whiteSpace: "nowrap" }}>{item.credits.toLocaleString(dateLocale())} <span className="n-grey">{t("panelsA.creditsWord")}</span></span><span className="n-grey" style={{ flex: "0 0 40px", textAlign: "end" }}>{percent(item.success_rate)}</span>
        </div>))}</div></> : null}
      <Sub title={t("panelsA.analytics.decisions")} />
      {decisions ? <>{decisions.approved + decisions.declined + decisions.expired ? <Split label={t("panelsA.analytics.split", { approved: decisions.approved, declined: decisions.declined, expired: decisions.expired })} whole={decisions.approved + decisions.declined + decisions.expired} parts={[{ id: "yes", color: "green", value: decisions.approved, title: t("panelsA.analytics.approved") }, { id: "no", color: "orange", value: decisions.declined, title: t("panelsA.analytics.skipped") }, { id: "late", color: "slate", value: decisions.expired, title: t("panelsA.analytics.expired") }]} /> : null}
        <div style={{ marginTop: 6 }}><Fact dot={tint("green")} label={t("panelsA.analytics.approved")} value={decisions.approved} /><Fact dot={tint("orange")} label={t("panelsA.analytics.skipped")} value={decisions.declined} /><Fact dot={tint("slate")} label={t("panelsA.analytics.outOfTime")} value={decisions.expired} /><Fact label={t("panelsA.analytics.howFast")} value={duration(decisions.median_answer_ms)} /></div></>
        : <div><Fact label={t("panelsA.analytics.waited")} value={autonomy.approval_interrupted_runs} /><Fact label={t("panelsA.analytics.afterYes")} value={autonomy.completed_with_approval} /></div>}
      <div style={{ marginTop: 14 }}><More title={t("panelsA.analytics.table")}><Table head={[weekly ? t("panelsA.analytics.weekFrom") : t("panelsA.analytics.day"), t("panelsA.analytics.runs"), t("panelsA.credits")]} rows={time.map((item) => [shortDate(item.day, true), item.runs.toLocaleString(dateLocale()), item.credits.toLocaleString(dateLocale())])} /></More></div>
    </>
  );
}
