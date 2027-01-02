"use client";

// What the sidebar and the shell need of a session without loading the chat: names, addresses and placeholders.

import { t } from "@/lib/i18n/screens/shell";
import type { ThreadSummary } from "@/lib/api";
import { Button, Empty, Loading } from "../kit";
import { hashSession } from "../sessions";
import { useShell } from "./ShellData";

/** The everyday chat with the Space bot, kept as one session. */
export const TODAY = "Today";
export const isHash = (thread: ThreadSummary) => /^#[a-z]+$/.test(thread.title ?? "");
/** The name to show. The stored title stays as it is: code compares it. */
export const sessionName = (thread: ThreadSummary) => thread.title === TODAY ? t("shell.today") : localRunTitle(thread.title?.trim() || t("shell.newSession"));
/** A scheduled run's chat is named with its UTC start; show the reader's own clock. */
export const localRunTitle = (title: string) => title.replace(/^(Project routine|Heartbeat) — (\d{4}-\d\d-\d\d) (\d\d:\d\d)$/, (all, kind: string, day: string, time: string) => {
  const at = new Date(`${day}T${time}:00Z`), two = (n: number) => String(n).padStart(2, "0");
  return Number.isNaN(at.getTime()) ? all : `${kind} — ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
});
export const threadPath = (thread: ThreadSummary, spaceBotId?: string | null) => {
  if (thread.project_id && thread.project_id === spaceBotId) {
    const hash = isHash(thread) ? hashSession(thread.title!.slice(1)) : undefined;
    return hash ? hash.path : thread.title === TODAY ? "tickets" : `tickets/${thread.id}`;
  }
  return thread.project_id ? `bots/${thread.project_id}/chats/${thread.id}` : `threads/${thread.id}`;
};

/** Words typed on the new session page, sent once the session is open. */
export const opening = new Map<string, { text: string; files?: File[] }>();

export function SessionSkeleton() {
  return <><div className="n-top" /><div className="n-canvas show-canvas" style={{ gridTemplateColumns: "minmax(0,1fr) minmax(0,392px)" }}><div className="n-panel"><div className="n-panel-body"><Loading rows={4} /></div></div><div className="n-panel chat"><div className="n-panel-body"><Loading rows={2} /></div></div></div></>;
}
export function Shut({ title, children }: { title: string; children?: React.ReactNode }) {
  const { go } = useShell();
  return <div className="n-page" style={{ minHeight: "100%" }}><div className="n-page-card"><Empty title={title}>{children}<Button tone="dark" onClick={() => go("")}>{t("shell.goHome")}</Button></Empty></div></div>;
}

/** One row for each schedule: its newest chat stands for it. The older ones stay reachable from the schedule. */
export function onePerSchedule<T extends { id: string; updated_at: string; schedule_id?: string | undefined }>(list: readonly T[], keep?: string | null): T[] {
  const newest = new Map<string, T>();
  for (const item of list) {
    const held = item.schedule_id ? newest.get(item.schedule_id) : undefined;
    if (item.schedule_id && (!held || item.updated_at > held.updated_at)) newest.set(item.schedule_id, item);
  }
  return list.filter((item) => !item.schedule_id || item.id === keep || newest.get(item.schedule_id) === item);
}
