"use client";

// Small pieces the work panels share: faces, soft lines, bars and columns.

import { t as st } from "@/lib/i18n/screens/people";
import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { alwaysApproveAction, approveAction, getAssistantPolicy, rejectAction, updateAssistantPolicy, type Project, type ThreadSummary } from "@/lib/api";
import { ApiError } from "@/lib/request";
import { humanAction } from "../../chat/human-action";
import { Icon, type IconName } from "../../icons";
import { LetterAvatar, LogoTile, botAccent } from "../../avatar";
import { plainError, useFeedback } from "../../kit";
import { useShell } from "../../shell/ShellData";
import type { Ask } from "./requests";

export const nameOf = (bot: Project) => bot.role === "space" ? st("people.work.spaceBot") : bot.name;
export function Face({ bot, name, size = 28 }: { bot?: Project | undefined; name?: string | undefined; size?: number }) {
  if (bot?.role === "space") return <LogoTile size={size} />;
  return bot ? <LetterAvatar name={bot.name} color={botAccent(bot.id, bot.avatar_key).hex} size={size} /> : <LetterAvatar name={name ?? "Naelao"} size={size} />;
}
export function IconFace({ icon }: { icon: IconName }) {
  return <span aria-hidden="true" style={{ flex: "none", width: 28, height: 28, borderRadius: "50%", display: "inline-flex", alignItems: "center", justifyContent: "center", background: "var(--soft)", color: "var(--grey)" }}><Icon name={icon} size={15} /></span>;
}

/** One line in a small panel. */
export function SoftLine({ children, end, onOpen }: { children: React.ReactNode; end?: React.ReactNode; onOpen?: (() => void) | undefined }) {
  const inner = <><span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "start" }}>{children}</span>{end ? <span className="n-grey" style={{ flex: "none", fontSize: 12 }}>{end}</span> : null}</>;
  return onOpen ? <button type="button" className="n-soft" style={{ border: 0, width: "100%", minHeight: 40 }} onClick={onOpen}>{inner}</button> : <div className="n-soft" style={{ minHeight: 40 }}>{inner}</div>;
}
export const SoftLines = ({ children }: { children: React.ReactNode }) => <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>{children}</div>;
export const Sub = ({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) => <div className="n-line" style={{ marginTop: 22, minHeight: 28 }}><strong style={{ fontSize: 14 }}>{title}</strong>{children ? <span className="n-line n-grey n-small n-push">{children}</span> : null}</div>;

/** The large numbers at the top of a panel. */
export function Big({ value, label, note, tone, onOpen }: { value: React.ReactNode; label: string; note?: React.ReactNode; tone?: "warn" | undefined; onOpen?: (() => void) | undefined }) {
  const inner = <><strong className="n-display" style={{ fontSize: 32, fontWeight: 700, lineHeight: 1.15 }}>{value}</strong><span style={{ fontWeight: 600 }}>{label}</span>{note ? <span className="n-small" style={{ color: tone ? "var(--t-amber)" : "var(--grey)" }}>{note}</span> : null}</>;
  const style: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 2, minWidth: 0, textAlign: "start" };
  return onOpen ? <button type="button" onClick={onOpen} style={{ ...style, border: 0, padding: 0, background: "none" }}>{inner}</button> : <div style={style}>{inner}</div>;
}
export const Bigs = ({ children }: { children: React.ReactNode }) => <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "18px 16px", marginTop: 14 }}>{children}</div>;

export const tint = (color: string) => `rgb(var(--c-${color}))`;
export function Legend({ items }: { items: Array<{ id: string; label: string; color: string; value?: string }> }) {
  return <ul className="n-line" style={{ gap: "6px 20px" }}>{items.map((item) => <li key={item.id} style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><i aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: tint(item.color) }} />{item.label}{item.value ? <span className="n-grey">{item.value}</span> : null}</li>)}</ul>;
}
/** One bar cut into parts of a whole. */
export function Split({ parts, whole, label }: { parts: Array<{ id: string; color: string; value: number; title: string }>; whole: number; label: string }) {
  return <div role="img" aria-label={label} style={{ display: "flex", gap: 2, height: 14, borderRadius: 7, overflow: "hidden", background: "var(--track)" }}>{parts.filter((part) => part.value > 0).map((part) => <span key={part.id} title={part.title} style={{ width: `${Math.min(100, part.value / Math.max(1, whole) * 100)}%`, minWidth: 3, background: tint(part.color) }} />)}</div>;
}

export interface Column { key: string; label: string; title: string; value: number; parts?: Array<{ id: string; color: string; value: number }> }
/** Columns over time. The last one is now, so it is the strong one unless the columns are cut by bot. */
export function Columns({ items, label, height = 170, ends }: { items: Column[]; label: string; height?: number; ends?: [string, string] }) {
  const top = Math.max(1, ...items.map((item) => item.value));
  const every = Math.ceil(items.length / 10);
  const peak = items.findIndex((item) => item.value === top);
  return (
    <div role="img" aria-label={label}>
      <div style={{ display: "flex", alignItems: "flex-end", gap: items.length > 20 ? 3 : "clamp(3px, 1.2%, 10px)", height, borderBottom: "1px solid var(--rule)" }}>
        {items.map((item, index) => (
          <div key={item.key} title={item.title} style={{ flex: 1, minWidth: 0, height: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "center", gap: 4 }}>
            {index === peak && item.value > 0 ? <strong className="n-small" style={{ whiteSpace: "nowrap" }}>{item.value.toLocaleString(dateLocale())}</strong> : null}
            <div style={{ width: "100%", maxWidth: 84, height: item.value ? `max(4px, ${item.value / top * 86}%)` : 2, borderRadius: "6px 6px 0 0", overflow: "hidden", display: "flex", flexDirection: "column-reverse", gap: 1, background: item.parts?.length ? undefined : item.value === 0 ? "var(--track)" : index === items.length - 1 ? tint("orange") : "var(--bar)" }}>
              {item.parts?.map((part) => <span key={part.id} style={{ flex: `${part.value} 0 0`, minHeight: 1, background: tint(part.color) }} />)}
            </div>
          </div>))}
      </div>
      <div className="n-grey n-small" style={{ display: "flex", justifyContent: "space-between", gap: 4, marginTop: 6 }}>
        {ends ? ends.map((end) => <span key={end}>{end}</span>) : items.map((item, index) => <span key={item.key} style={{ flex: 1, minWidth: 0, textAlign: "center", whiteSpace: "nowrap", overflow: "visible" }}>{(items.length - 1 - index) % every === 0 ? item.label : ""}</span>)}
      </div>
    </div>
  );
}
export function Table({ head, rows }: { head: string[]; rows: Array<Array<React.ReactNode>> }) {
  const cell = (index: number): React.CSSProperties => ({ padding: "8px 0 8px 12px", textAlign: index ? "end" : "start", ...(index ? {} : { paddingInlineStart: 0, overflowWrap: "anywhere" }) });
  return <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse" }}><thead><tr>{head.map((text, index) => <th key={text} scope="col" className="n-grey n-small" style={{ ...cell(index), fontWeight: 400 }}>{text}</th>)}</tr></thead>
    <tbody>{rows.map((row, at) => <tr key={at} style={{ borderTop: "1px solid var(--line)" }}>{row.map((value, index) => <td key={index} style={cell(index)}>{value}</td>)}</tr>)}</tbody></table></div>;
}
/** A label with its value on the right. */
export const Fact = ({ label, value, dot }: { label: React.ReactNode; value: React.ReactNode; dot?: string }) => <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0" }}>{dot ? <i aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: dot, flex: "none" }} /> : null}<span style={{ flex: 1, minWidth: 0 }}>{label}</span><strong style={{ textAlign: "end" }}>{value}</strong></div>;

export const refused = (cause: unknown) => cause instanceof ApiError && (cause.status === 403 || cause.status === 401);

export const threadPath = (thread: ThreadSummary, spaceBotId: string | undefined) => {
  const host = thread.viewer_group_bot_ids?.[0] ?? thread.group_host_bot_id ?? thread.project_id;
  return !host ? `threads/${thread.id}` : host === spaceBotId ? `tickets/${thread.id}` : `bots/${host}/chats/${thread.id}`;
};

/** Which bot and session a request came from. A request of another Space only knows its Space. */
export function useAsker() {
  const { threads, botById, spaceId } = useShell();
  return React.useCallback((item: Ask) => {
    const here = item.space_id === spaceId;
    const thread = here ? threads.find((entry) => entry.session_id === item.session_id) : undefined;
    const bot = botById(thread?.project_id);
    return { here, bot, name: bot ? nameOf(bot) : here ? st("people.aBot") : st("people.work.aBotIn", { space: item.space_name }), place: thread?.title ?? (here ? "" : item.space_name) };
  }, [threads, botById, spaceId]);
}

/** Yes, no and "never ask again" for a paused action, in the Space it belongs to. */
export function useDecide(onDone?: () => void) {
  const { session, reloadApprovals } = useShell();
  const { say } = useFeedback();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [gone, setGone] = React.useState<ReadonlySet<string>>(new Set());
  const settle = React.useCallback((id: string) => { setGone((now) => new Set(now).add(id)); reloadApprovals(); onDone?.(); }, [reloadApprovals, onDone]);
  const decide = async (item: Ask, answer: "yes" | "no" | "always", why = "") => {
    setBusy(item.id);
    try {
      if (answer === "no") await rejectAction(item.space_id, item.id, why.trim() || t("appr.declinedByOwner"), session);
      else await approveAction(item.space_id, item.id, session);
      settle(item.id);
      if (answer !== "always") { say(answer === "yes" ? t("appr.saidYes") : why.trim() ? t("appr.sentBack") : t("appr.skipped")); return; }
      try {
        const before = await getAssistantPolicy(item.space_id, session);
        await alwaysApproveAction(item.space_id, item.tool_name, session);
        say(t("appr.neverAgain", { action: humanAction(item.tool_name) }), () => {
          void updateAssistantPolicy(item.space_id, session, { auto_approved_actions: before.auto_approved_actions, ask_before_actions: before.ask_before_actions ?? [] }).then(() => { say(t("appr.willAsk")); onDone?.(); }, () => say(t("appr.undoFailed")));
        });
        onDone?.();
      } catch { say(t("appr.onlyThisTime")); }
    } catch (cause) { say(plainError(cause, t("appr.notThrough"))); reloadApprovals(); } finally { setBusy(null); }
  };
  return { busy, gone, decide, settle };
}
/** Nothing here yet: in the middle of a panel, with one thing to do. */
export const Blank = ({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) => <div style={{ margin: "auto", padding: "28px 0", maxWidth: 380, display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}><h3>{title}</h3>{children ? <p className="n-lead">{children}</p> : null}{action}</div>;
