"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { listSessions, listSpaceMembers } from "@/lib/api";
import { getSpacePlan } from "@/lib/plan-api";
import { modelLabel } from "@/lib/model-label";
import { getSpaceUsage } from "@/lib/usage-api";
import { categoryBars, formatTokens, isUsageEmpty, usageRowName, usageSummaryCsv, type UsagePeriod, type UsageSummary, type UsageWindowKey } from "@/lib/usage-format";
import { botAccent } from "../avatar";
import { saveText } from "../chat/cards";
import { Bar, Button, Failed, Loading, More, Note, PanelHead, Row, Rows, Segment, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { CHART_COLORS, chartColors } from "./work/crew";
import { clock, dayOf, shortDate, timeOf } from "./work/format";
import { Blank, Columns, Fact, IconFace, Legend, SoftLine, SoftLines, Split, Sub, Table, nameOf, refused } from "./work/parts";
import { cycleUsage, lastDays, runsOut } from "./work/trend";

const PAYERS: Record<string, (() => [string, string]) | undefined> = {
  platform: () => ["Naelao", t("panelsB.use.payer.platformSub")], legacy: () => [t("panelsB.use.payer.legacy"), t("panelsB.use.payer.legacySub")], user: () => [t("panelsB.use.payer.user"), t("panelsB.use.payer.userSub")], byok: () => [t("panelsB.use.payer.byok"), t("panelsB.use.payer.byokSub")], guest: () => [t("panelsB.use.payer.guest"), t("panelsB.use.payer.guestSub")],
};
const WINDOWS: Record<UsageWindowKey, () => string> = { "5h": () => t("panelsB.use.win.5h"), day: () => t("panelsB.use.win.day"), week: () => t("panelsB.use.win.week"), cycle: () => t("panelsB.use.win.cycle") };
const credits = (value: number) => value.toLocaleString(dateLocale(), { maximumFractionDigits: value < 10 ? 2 : 0 });
const byCost = <T extends { cost_credits: number }>(rows: Record<string, T>) => Object.entries(rows).sort((a, b) => b[1].cost_credits - a[1].cost_credits);

export default function Usage({ spaceId, session, small }: PanelProps) {
  const { botById, bots, spaceBot, threads, go } = useShell();
  const [period, setPeriod] = React.useState<UsagePeriod>("month");
  const usage = useLoad(async () => {
    try { return { closed: false as const, value: await getSpaceUsage(spaceId, session, period) }; } catch (cause) { if (refused(cause)) return { closed: true as const }; throw cause; }
  }, [spaceId, period]);
  // The 14 days always come from the rolling window, so they are whole on the first of a month too.
  const recent = useLoad(() => getSpaceUsage(spaceId, session, "30d").catch(() => null), [spaceId]);
  const plan = useLoad(() => getSpacePlan(spaceId, session).catch(() => null), [spaceId]);
  const others = useLoad(async () => {
    if (small) return [];
    const lists = await Promise.allSettled([listSessions(spaceId, session, 100).then((all) => all.map((item) => [item.id, item.title ?? ""] as const)), listSpaceMembers(spaceId, session).then((all) => all.map((item) => [item.end_user_id, item.display_name || item.email || ""] as const))]);
    return lists.flatMap((list) => list.status === "fulfilled" ? list.value : []);
  }, [spaceId, small]);
  const names = React.useMemo(() => new Map<string, string>([...(others.data ?? []), ...threads.flatMap((thread) => [[thread.id, thread.title ?? ""], ...(thread.session_id ? [[thread.session_id, thread.title ?? ""]] : [])] as Array<[string, string]>), ...[...(spaceBot ? [spaceBot] : []), ...bots].map((bot) => [bot.id, nameOf(bot)] as [string, string])].filter(([, name]) => name)), [others.data, threads, bots, spaceBot]);

  const sub = plan.data?.plan ?? null, included = sub?.included_credits ?? 0;
  const head = <PanelHead title={t("panelsB.use.title")}>{small ? null : <Segment label={t("panelsB.use.period")} value={period} onChange={setPeriod} options={[{ value: "month", label: t("panelsB.use.month") }, { value: "30d", label: t("panelsB.use.days30") }]} />}</PanelHead>;
  if (usage.error) return <>{head}<div style={{ marginTop: 14 }}><Failed onRetry={() => void usage.reload()}>{t("panelsB.use.loadFail", { error: usage.error })}</Failed></div></>;
  if (!usage.data) return <>{head}<div style={{ marginTop: 14 }}><Loading /></div></>;
  if (usage.data.closed) return <>{head}<Blank title={t("panelsB.use.closedTitle")}>{t("panelsB.use.closedText")}</Blank></>;

  const data = usage.data.value, used = data.totals.cost_credits;
  const forecast = period === "month" ? runsOut(cycleUsage(data, sub), sub) : null, left = included ? included - cycleUsage(data, sub) : null;
  const perBot = byCost(data.by_project).filter(([, row]) => row.cost_credits > 0);
  const colors = chartColors(perBot.map(([id]) => ({ id, color: botAccent(id, botById(id)?.avatar_key).name })));
  const kinds = categoryBars(data).filter((row) => row.cost_credits > 0);
  const parts = perBot.length ? perBot.slice(0, 8).map(([id, row]) => ({ id, label: usageRowName("Bot", id, names), value: row.cost_credits, color: colors.get(id) ?? "slate" })) : kinds.map((row, index) => ({ id: row.key, label: row.label, value: row.cost_credits, color: CHART_COLORS[index] ?? "slate" }));
  const outLine = forecast ? forecast.early ? t("panelsB.use.outEarly", { out: shortDate(forecast.at), end: shortDate(forecast.end) }) : t("panelsB.use.outLast", { end: shortDate(forecast.end) }) : null;

  if (small) return <>{head}<SoftLines><SoftLine>{included ? t("panelsB.use.smallUsedOf", { used: credits(used), total: credits(included) }) : t("panelsB.use.smallUsed", { used: credits(used) })}</SoftLine>{parts.slice(0, 3).map((part) => <SoftLine key={part.id} end={credits(part.value)}>{part.label}</SoftLine>)}</SoftLines></>;

  const days = recent.data ? lastDays(recent.data.by_day, 14) : [], busiest = days.reduce((best, day) => day.credits > best.credits ? day : best, { day: "", credits: 0 });
  const ownKey = (data as { byok?: { tokens: number; events: number } }).byok;
  const windows = data.window_usage.windows.filter((row) => row.status !== "unavailable" && row.used_micros !== null);
  return (
    <>
      {head}
      {isUsageEmpty(data) ? <Blank title={t("panelsB.use.noneTitle")} action={<Button tone="line" onClick={() => go("plan")}>{t("panelsB.use.seePlan")}</Button>}>{included ? `${t("panelsB.use.planHas", { plan: sub!.name, credits: credits(included) })} ` : ""}{t("panelsB.use.noneText")}</Blank> : <>
        {left !== null && left <= 0 ? <div style={{ marginTop: 12 }}><Note tone="bad"><span className="n-line"><span style={{ flex: "1 1 200px" }}>{sub ? t("panelsB.use.goneOn", { date: shortDate(sub.cycle_end) }) : t("panelsB.use.gone")}</span><Button size="small" tone="line" onClick={() => go("plan")}>{t("panelsB.use.changePlan")}</Button></span></Note></div>
          : left !== null && left < included * 0.2 ? <div style={{ marginTop: 12 }}><Note tone="warn">{t("panelsB.use.leftUntil", { left: credits(left), date: shortDate(sub!.cycle_end) })}</Note></div> : null}
        <div className="n-line" style={{ marginTop: 12, alignItems: "baseline" }}><strong className="n-display" style={{ fontSize: 40, fontWeight: 700, lineHeight: 1.1 }}>{credits(used)}</strong><span className="n-grey">{included && period === "month" ? t("panelsB.use.ofCredits", { total: credits(included) }) : t("panelsB.use.credits")}</span>
          <span className="n-line n-push"><Button tone="line" onClick={() => saveText(`naelao-usage-${new Date().toISOString().slice(0, 10)}.csv`, usageSummaryCsv(data), "text/csv;charset=utf-8")}>{t("panelsB.use.export")}</Button><Button tone="line" onClick={() => go("plan")}>{t("panelsB.use.changePlan")}</Button></span></div>
        <div style={{ margin: "12px 0 10px" }}><Split label={parts.map((part) => `${part.label}: ${credits(part.value)}`).join(", ")} whole={Math.max(used, period === "month" ? included : 0)} parts={parts.map((part) => ({ ...part, title: t("panelsB.use.partTitle", { label: part.label, value: credits(part.value) }) }))} /></div>
        <Legend items={parts.map((part) => ({ ...part, value: credits(part.value) }))} />
        {ownKey?.events ? <p className="n-grey" style={{ marginTop: 10 }}>{t("panelsB.use.ownKeyTokens", { tokens: formatTokens(ownKey.tokens) })}</p> : null}
        {outLine ? <p className="n-grey" style={{ marginTop: 10 }}>{outLine}</p> : null}
        {days.length ? <><Sub title={t("panelsB.use.last14")}>{busiest.credits ? t("panelsB.use.busiest", { date: shortDate(busiest.day, true) }) : null}</Sub>
          <Columns height={150} label={t("panelsB.use.perDay", { list: days.map((day) => `${shortDate(day.day, true)}: ${credits(day.credits)}`).join(", ") })} ends={[shortDate(days[0]!.day, true), t("panelsB.use.today")]} items={days.map((day) => ({ key: day.day, label: "", title: t("panelsB.use.dayTitle", { date: shortDate(day.day, true), value: credits(day.credits) }), value: Math.round(day.credits * 100) / 100 }))} /></> : null}
        {windows.length ? <><Sub title={t("panelsB.use.roomLeft")} />{windows.map((row) => { const spent = row.used_micros! / 10_000, limit = row.limit_micros ? row.limit_micros / 10_000 : null, resets = timeOf(row.resets_at); return (
          <div key={row.window} style={{ padding: "8px 0" }}><div className="n-line"><span>{WINDOWS[row.window]()}</span><span className="n-push">{credits(spent)}{limit ? <span className="n-grey"> {t("panelsB.use.of", { limit: credits(limit) })}</span> : null}</span></div>
            {limit ? <div style={{ margin: "6px 0 4px" }}><Bar label={WINDOWS[row.window]()} value={spent / limit * 100} color={spent / limit > 0.8 ? tone : undefined} /></div> : null}
            <span className="n-grey n-small">{[Number.isNaN(resets) ? "" : t("panelsB.use.moreFrom", { time: dayOf(resets) === "Today" && resets - Date.now() < 86_400_000 ? clock(resets) : `${shortDate(resets)}, ${clock(resets)}` }), row.held_micros ? t("panelsB.use.held", { amount: credits(row.held_micros / 10_000) }) : ""].filter(Boolean).join(". ")}</span></div>); })}</> : null}
        {Object.keys(data.by_payer_kind).length ? <Rows label={t("panelsB.use.whoPaid")}>{byCost(data.by_payer_kind).map(([kind, row]) => <Row key={kind} lead={<IconFace icon={kind === "user" ? "people" : "wallet"} />} title={PAYERS[kind]?.()[0] ?? kind.replace(/_/g, " ")} sub={PAYERS[kind]?.()[1]}><strong style={{ marginInlineEnd: 4 }}>{credits(row.cost_credits)}</strong></Row>)}</Rows> : null}
        <div style={{ marginTop: 16 }}><More title={t("panelsB.use.details")}>
          {kinds.length ? <Table head={[t("panelsB.use.whatFor"), t("panelsB.use.colCredits")]} rows={kinds.map((row) => [row.label, credits(row.cost_credits)])} /> : null}
          {perBot.length ? <Table head={[t("panelsB.use.colBot"), t("panelsB.use.colTimes"), t("panelsB.use.colCredits")]} rows={perBot.slice(0, 50).map(([id, row]) => [usageRowName("Bot", id, names), row.events.toLocaleString(dateLocale()), credits(row.cost_credits)])} /> : null}
          {data.by_model.length ? <Table head={[t("panelsB.use.colModel"), t("panelsB.use.colTokens"), t("panelsB.use.colCredits")]} rows={data.by_model.slice(0, 10).map((row: UsageSummary["by_model"][number] & { byok?: true }) => [modelLabel(row.model_id), formatTokens(row.tokens), row.byok ? t("panelsB.use.ownKeyFree") : credits(row.cost_credits)])} /> : null}
          {Object.keys(data.by_chat).length ? <Table head={[t("panelsB.use.colSession"), t("panelsB.use.colTimes"), t("panelsB.use.colCredits")]} rows={byCost(data.by_chat).slice(0, 50).map(([id, row]) => [usageRowName("Chat", id, names).replace(/^Chat /, `${t("panelsB.use.colSession")} `), row.events.toLocaleString(dateLocale()), credits(row.cost_credits)])} /> : null}
          {Object.keys(data.by_payer_id).length ? <Table head={[t("panelsB.use.paidBy"), t("panelsB.use.colTimes"), t("panelsB.use.colCredits")]} rows={byCost(data.by_payer_id).slice(0, 50).map(([id, row]) => [usageRowName("Account", id, names), row.events.toLocaleString(dateLocale()), credits(row.cost_credits)])} /> : null}
          <div><Fact label={t("panelsB.use.times")} value={data.totals.events.toLocaleString(dateLocale())} />{data.totals.unpriced_events ? <Fact label={t("panelsB.use.free")} value={data.totals.unpriced_events.toLocaleString(dateLocale())} /> : null}</div>
          <p className="n-grey n-small">{t("panelsB.use.footnote")}{data.truncated ? ` ${t("panelsB.use.truncated")}` : ""}</p>
        </More></div>
      </>}
    </>
  );
}
const tone = "var(--t-orange)";
