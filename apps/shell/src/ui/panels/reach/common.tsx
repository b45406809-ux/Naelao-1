"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { assistantMailApi, type SessionCredentials } from "@/lib/api";
import { userFacingErrorMessage } from "@/lib/user-facing-errors";
import { Button, IconButton, Note, useFeedback } from "../../kit";

export interface Where { spaceId: string; session: SessionCredentials; projectId?: string | undefined }
export type Call = <T>(action: string, args?: Record<string, unknown>, write?: boolean) => Promise<T>;

export const errorText = (cause: unknown, fallback = st("bots.didnt")): string => {
  const text = userFacingErrorMessage(cause, undefined, fallback);
  return /^\w+_\w+$/.test(text.trim()) ? fallback : text;
};

/** The mail, phone and services endpoint, bound to this Space (or bot). */
export function useCall({ spaceId, session, projectId }: Where): Call {
  return React.useCallback(<T,>(action: string, args: Record<string, unknown> = {}, write = false) =>
    assistantMailApi<T>(spaceId, session, { action, ...(projectId ? { projectId } : {}), ...args }, write), [spaceId, session, projectId]);
}

/** One action at a time, with the button that started it busy and a plain error under the form. */
export function useAct() {
  const { say } = useFeedback();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const live = React.useRef(true);
  React.useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const act = React.useCallback(async <T,>(key: string, run: () => Promise<T>, done?: string): Promise<T | undefined> => {
    setBusy(key); setError(null);
    try {
      const result = await run();
      if (done) say(done);
      return result;
    } catch (cause) {
      if (live.current) setError(errorText(cause)); else say(errorText(cause));
      return undefined;
    } finally { if (live.current) setBusy(null); }
  }, [say]);
  return { busy, error, setError, act };
}
export const Problem = ({ children }: { children: string | null }) => children ? <Note tone="bad">{children}</Note> : null;

export function Back({ children, onBack }: { children: React.ReactNode; onBack: () => void }) {
  return <div className="n-line" style={{ marginInlineStart: -8, flexWrap: "nowrap" }}><IconButton icon="back" label={st("bots.back")} onClick={onBack} /><strong style={{ minWidth: 0 }}>{children}</strong></div>;
}

/** Text to paste somewhere else, with its copy button. */
export function CopyText({ text, label, block }: { text: string; label: string; block?: boolean }) {
  const { say } = useFeedback();
  const copy = () => void navigator.clipboard.writeText(text).then(() => say(t("t.copied")), () => say(t("t.copyManual")));
  return (
    <div className="n-line" style={{ flexWrap: "nowrap", alignItems: block ? "flex-start" : "center" }}>
      <code className="n-pre" style={{ flex: 1, minWidth: 0 }}>{text}</code>
      <Button tone="line" size="small" aria-label={label} onClick={copy}>{st("bots.copyWord")}</Button>
    </div>
  );
}

/** Numbered steps, as on every "connect" screen. */
export function Steps({ children }: { children: React.ReactNode }) {
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 14 }}>
      {React.Children.toArray(children).map((child, index) => (
        <li key={index} style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
          <span className="n-small" aria-hidden="true" style={{ flex: "none", width: 24, height: 24, borderRadius: "50%", background: "var(--soft)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 600 }}>{index + 1}</span>
          <div className="n-stack" style={{ flex: 1, gap: 8, paddingTop: 2 }}>{child}</div>
        </li>
      ))}
    </ol>
  );
}

export function Letter({ name, logo, color, size = 36 }: { name: string; logo?: string | undefined; color?: string | undefined; size?: number }) {
  const [broken, setBroken] = React.useState(false);
  const box: React.CSSProperties = { width: size, height: size, borderRadius: size * 0.28, overflow: "hidden", fontSize: Math.round(size * 0.38) };
  if (logo && !broken) return <span className="n-tile" aria-hidden="true" style={{ ...box, background: "#fff", border: "1px solid var(--line)" }}><img src={logo} alt="" loading="lazy" onError={() => setBroken(true)} style={{ width: "66%", height: "66%", objectFit: "contain" }} /></span>;
  return <span className="n-tile" aria-hidden="true" style={{ ...box, background: color ?? TILES[[...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % TILES.length]!, color: "#fff" }}>{name.slice(0, 1).toUpperCase()}</span>;
}
const TILES = ["#a8326b", "#1f47c4", "#1f6b3a", "#2f6a96", "#6b3fc4", "#0f7f82", "#9c4312"];

export const day = (value: string | number | null | undefined): string => {
  const date = value == null ? null : new Date(value);
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString(dateLocale(), { day: "numeric", month: "short", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
};
export const moment = (value: string | number | null | undefined): string => value == null || Number.isNaN(new Date(value).getTime()) ? "" : new Date(value).toLocaleString(dateLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const words = (code: string): string => { const text = code.replace(/[_-]+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
export const credits = (count: number): string => st("bots.ncred", { count, n: count.toLocaleString(dateLocale()) });

/** True when the element is at least this wide. A panel can be narrow on a wide screen, so the window's width won't do. */
export function useWide(ref: React.RefObject<HTMLElement>, width: number): boolean {
  const [wide, setWide] = React.useState(false);
  React.useEffect(() => {
    if (!ref.current) return;
    const watch = new ResizeObserver(([entry]) => entry && setWide(entry.contentRect.width >= width));
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [ref, width]);
  return wide;
}

/** A list with the open item beside it, or in its place when there is no room for both. */
export function ListAndOne({ list, one, onBack, top }: { list: React.ReactNode; one: React.ReactNode; onBack: () => void; top?: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const room = useWide(ref, 600), wide = room && Boolean(one);
  return (
    <div ref={ref} className="n-stack">
      {(room || !one) && top}
      <div style={wide ? { display: "grid", gridTemplateColumns: "minmax(200px, 2fr) minmax(0, 3fr)", gap: 24, alignItems: "start" } : undefined}>
        {(wide || !one) && <div style={{ minWidth: 0 }}>{list}</div>}
        {one && <div className="n-stack">{!wide && <Back onBack={onBack}>{st("bots.all")}</Back>}{one}</div>}
      </div>
    </div>
  );
}

/** One line of the list beside an open item. */
export function Pick({ lead, title, sub, on, onOpen, children }: { lead: React.ReactNode; title: React.ReactNode; sub: React.ReactNode; on: boolean; onOpen: () => void; children?: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onOpen} className="n-line" style={{ width: "100%", flexWrap: "nowrap", gap: 10, padding: 10, border: 0, borderRadius: 14, textAlign: "start", background: on ? "var(--soft)" : "none" }}>
      {lead}<span className="n-row-text" style={{ flexBasis: 0 }}><span className="n-row-title">{title}</span><span className="n-row-sub">{sub}</span></span>{children}
    </button>
  );
}

export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Like More, but what's inside only loads once it is opened. */
export function Later({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  const [seen, setSeen] = React.useState(false);
  return <details className="n-details" onToggle={(event) => { if (event.currentTarget.open) setSeen(true); }}><summary>{title}</summary><div className="n-stack" style={{ paddingBottom: 12 }}>{seen && children}</div></details>;
}
