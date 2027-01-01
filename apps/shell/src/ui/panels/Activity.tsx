"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { listNotifications, markNotificationRead, openApprovalIds, type AppNotification } from "@/lib/api";
import { roleAtLeast } from "@/lib/roles";
import { Button, Failed, Loading, PanelHead, Row, Rows, SearchField, Segment, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { STATUS_PAGE, closeSettled, newsOf, newsPath, type News } from "./work/activity";
import { Alerts } from "./work/Alerts";
import { AuditLog } from "./work/AuditLog";
import { ago, clock, dayOf, shortDate } from "./work/format";
import { Blank, Face, IconFace, SoftLine, SoftLines, nameOf } from "./work/parts";
import { t as st } from "@/lib/i18n/screens/panels-a";

type View = "all" | "needs" | "done" | "problem" | "alerts" | "log";
const EMPTY = {
  all: ["panelsA.activity.allTitle", "panelsA.activity.all"], needs: ["panelsA.activity.needsTitle", "panelsA.activity.needs"],
  done: ["panelsA.activity.doneTitle", "panelsA.activity.done"], problem: ["panelsA.activity.problemTitle", "panelsA.activity.problem"],
} as const;
const DAYS = { Today: "panelsA.today", Yesterday: "panelsA.yesterday", Earlier: "panelsA.earlier" } as const;
const DOT: Record<News, string> = { needs: "var(--t-orange)", problem: "var(--ring-fail)", done: "var(--ring-done)", info: "var(--ink)" };

export default function Activity({ spaceId, session, bot, small, rest }: PanelProps) {
  const { space, botById, spaceBot, go } = useShell();
  const { say } = useFeedback();
  const one = bot && bot.role !== "space" ? bot : undefined;
  // The Space's log of who changed what, never inside one bot. A member is given only their own entries.
  const logs = !one && !!space;
  const [picked, setView] = React.useState<View>(rest[0] === "alerts" ? "alerts" : rest[0] === "log" ? "log" : "all");
  const view: View = picked === "log" && !logs ? "all" : picked;
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const { data, error, reload, setData } = useLoad(async () => {
    const items = await listNotifications(spaceId, session, { limit: 100, projectId: one?.id });
    // Read after the items, so a request raised in between is not taken for a closed one.
    const open = await openApprovalIds(spaceId, session).catch(() => null);
    return closeSettled(items, open, st("panelsA.activity.closed"));
  }, [spaceId, one?.id]);
  React.useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) void reload(); }, 60_000); return () => window.clearInterval(timer); }, [reload]);
  const items = [...(data ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)), fresh = items.filter((item) => item.status === "unread");
  const read = (item: AppNotification) => { if (item.status === "unread") { setData((now) => now?.map((other) => other.id === item.id ? { ...other, status: "read" as const } : other) ?? now); void markNotificationRead(spaceId, item.id, session).catch(() => {}); } };
  const open = (item: AppNotification) => { read(item); const path = newsPath(item, spaceBot?.id); if (path === STATUS_PAGE) window.open(path, "_blank", "noopener,noreferrer"); else if (path) go(path); };

  if (small) return (
    <><PanelHead title={st("panelsA.activity.title")} />{error ? <div style={{ marginTop: 10 }}><Failed onRetry={() => void reload()}>{st("panelsA.activity.notLoaded")}</Failed></div> : !data ? <div style={{ marginTop: 10 }}><Loading /></div>
      : <SoftLines>{items.slice(0, 4).map((item) => <SoftLine key={item.id} end={ago(item.created_at)} onOpen={() => open(item)}>{item.title}</SoftLine>)}{items.length ? null : <span className="n-grey">{st("panelsA.activity.nothing")}</span>}</SoftLines>}</>);

  const label = (news: News, text: string) => { const n = fresh.filter((item) => newsOf(item) === news).length; return n ? `${text} ${n}` : text; };
  const words = query.trim().toLowerCase();
  const shown = items.filter((item) => (view === "all" || newsOf(item) === view) && (!words || `${item.title} ${item.body} ${item.project_id ? botById(item.project_id)?.name ?? "" : ""}`.toLowerCase().includes(words)));
  const readAll = async () => {
    setBusy(true);
    const results = await Promise.allSettled(fresh.map((item) => markNotificationRead(spaceId, item.id, session)));
    if (results.some((result) => result.status === "rejected")) say(t("t.stayedUnread"));
    await reload(); setBusy(false);
  };
  return (
    <>
      <PanelHead title={st("panelsA.activity.title")}><Segment label={st("panelsA.show")} value={view} onChange={setView} options={[{ value: "all", label: st("panelsA.all") }, { value: "needs", label: label("needs", st("panelsA.activity.needsYou")) }, { value: "done", label: st("panelsA.done") }, { value: "problem", label: label("problem", st("panelsA.activity.problems")) }, { value: "alerts", label: st("panelsA.activity.alerts") }, ...(logs ? [{ value: "log" as const, label: st("panelsA.activity.log") }] : [])]} /></PanelHead>
      {view === "alerts" ? <Alerts spaceId={spaceId} session={session} />
        : view === "log" ? <AuditLog spaceId={spaceId} session={session} />
        : error ? <div style={{ marginTop: 14 }}><Failed onRetry={() => void reload()}>{st("panelsA.activity.notLoadedError", { error: String(error) })}</Failed></div>
          : !data ? <div style={{ marginTop: 14 }}><Loading /></div>
            : !items.length ? <Blank title={st(EMPTY.all[0])} action={<Button tone="line" onClick={() => setView("alerts")}>{st("panelsA.activity.chooseAlerts")}</Button>}>{one ? st("panelsA.activity.oneBot", { name: one.name }) : st(EMPTY.all[1])}</Blank>
              : <div style={{ marginTop: 12, flex: 1, display: "flex", flexDirection: "column" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}><div style={{ flex: 1, minWidth: 0 }}><SearchField value={query} onChange={setQuery} placeholder={st("panelsA.activity.search")} /></div>{fresh.length ? <Button busy={busy} onClick={() => void readAll()}>{st("panelsA.activity.markAll")}</Button> : null}</div>
                {(["Today", "Yesterday", "Earlier"] as const).map((day) => { const list = shown.filter((item) => dayOf(item.created_at) === day); return list.length ? (
                  <Rows key={day} label={st(DAYS[day])}>{list.map((item) => { const who = item.project_id ? botById(item.project_id) : undefined, news = newsOf(item), unread = item.status === "unread"; return (
                    <Row key={item.id} lead={who ? <Face bot={who} /> : <IconFace icon={news === "problem" ? "warn" : "bell"} />} title={item.title} sub={[who && !one && !item.title.includes(who.name) ? nameOf(who) : "", item.body].filter(Boolean).join(" · ")} onOpen={newsPath(item, spaceBot?.id) ? () => open(item) : unread ? () => read(item) : undefined}>
                      {unread ? <i role="img" aria-label={st("panelsA.activity.new")} style={{ width: 8, height: 8, borderRadius: "50%", background: DOT[news], marginInlineEnd: 8 }} /> : null}<span className="n-grey n-small" style={{ marginInlineEnd: 4 }} title={new Date(item.created_at).toLocaleString(dateLocale())}>{day === "Earlier" ? shortDate(item.created_at) : clock(item.created_at)}</span>
                    </Row>); })}</Rows>) : null; })}
                {shown.length ? null : words ? <p className="n-grey" style={{ marginTop: 18 }}>{st("panelsA.activity.noMatch", { query: query.trim() })}</p> : <Blank title={st(EMPTY[view][0])}>{st(EMPTY[view][1])}</Blank>}
              </div>}
    </>
  );
}
