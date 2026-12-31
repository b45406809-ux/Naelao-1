"use client";

// The pieces every panel is made of. Panels compose these; they do not invent their own buttons, rows or dialogs.

import * as React from "react";
import { LiveTick, sameData } from "./live";
import { createPortal } from "react-dom";
import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/shell";
import { Icon, type IconName } from "./icons";

type Tone = "dark" | "line" | "soft" | "red" | "card" | "quiet";

export const Button = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; size?: "big" | "small"; busy?: boolean | undefined; icon?: IconName }>(
  function Button({ tone = "quiet", size, busy, icon, className, children, disabled, ...rest }, ref) {
    return (
      <button ref={ref} type="button" {...rest} disabled={disabled || busy} aria-busy={busy || undefined} className={["n-btn", tone === "quiet" ? "" : tone, size ?? "", className ?? ""].filter(Boolean).join(" ")}>
        {busy ? <Ring state="running" size={14} /> : icon ? <Icon name={icon} size={15} /> : null}{children}
      </button>
    );
  });

export const IconButton = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; dark?: boolean; small?: boolean; iconSize?: number }>(
  function IconButton({ icon, label, dark, small, iconSize, className, ...rest }, ref) {
    return (
      <button ref={ref} type="button" aria-label={label} title={label} {...rest} className={["n-icon", dark ? "dark" : "", small ? "s" : "", className ?? ""].filter(Boolean).join(" ")}>
        <Icon name={icon} size={iconSize ?? (small ? 15 : 16)} />
      </button>
    );
  });

/** Running, done, failed or waiting, as the small ring used beside every session. */
export function Ring({ state, size = 16 }: { state: "running" | "done" | "failed" | "waiting"; size?: number }) {
  const color = state === "done" ? "var(--ring-done)" : state === "failed" ? "var(--ring-fail)" : "var(--ring-run)";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "none" }}>
      {state === "running" ? <><circle cx="8" cy="8" r="6.2" stroke="var(--track)" /><path className="n-spin" d="M8 1.8A6.2 6.2 0 0 1 14.2 8" /></>
        : state === "waiting" ? <><circle cx="8" cy="8" r="6.2" stroke="var(--track)" /><path d="M8 1.8A6.2 6.2 0 1 1 1.8 8" /></>
          : <><circle cx="8" cy="8" r="6.2" />{state === "done" ? <path d="M5.4 8.2l1.8 1.8 3.4-3.7" /> : <path d="M6.1 6.1l3.8 3.8M9.9 6.1L6.1 9.9" />}</>}
    </svg>
  );
}

/** Arrow keys for a `radiogroup`: they move to the next choice and pick it, or only move when picking has consequences. */
export function radioKeys(event: React.KeyboardEvent<HTMLElement>, pick = true) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)'));
  const at = all.indexOf(document.activeElement as HTMLElement);
  if (!step || at < 0) return;
  event.preventDefault();
  const next = all[(at + step + all.length) % all.length]!;
  next.focus();
  if (pick) next.click();
}

export function Segment<T extends string>({ value, options, onChange, label }: { value: T; options: ReadonlyArray<{ value: T; label: React.ReactNode }>; onChange: (value: T) => void; label: string }) {
  return (
    <div className="n-seg" role="group" aria-label={label}>
      {options.map((option) => <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  );
}

/** Panel title with its tabs or actions on the right. */
export function PanelHead({ title, lead, children }: { title: React.ReactNode; lead?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <>
      <div className="n-head"><h2>{title}</h2>{children}</div>
      {lead ? <p className="n-lead" style={{ marginTop: 4 }}>{lead}</p> : null}
    </>
  );
}

export function Row({ lead, title, sub, onOpen, pressed, href, children, ...rest }: { lead?: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; onOpen?: (() => void) | undefined; /** For a row that is one choice of several. */ pressed?: boolean | undefined; href?: string | undefined; children?: React.ReactNode } & { "data-testid"?: string }) {
  return (
    <div className="n-row" {...rest}>
      {lead}
      <span className="n-row-text">
        {href ? <a className="n-row-title" href={href}>{title}</a> : onOpen ? <button type="button" className="n-row-title" aria-pressed={pressed} onClick={onOpen}>{title}</button> : <span className="n-row-title">{title}</span>}
        {sub ? <span className="n-row-sub">{sub}</span> : null}
      </span>
      {children ? <span className="n-row-end">{children}</span> : null}
    </div>
  );
}

export function Rows({ label, children }: { label?: React.ReactNode; children: React.ReactNode }) {
  return <div>{label ? <span className="n-label">{label}</span> : null}<div className="n-rows">{children}</div></div>;
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean | undefined }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="n-switch" disabled={disabled} onClick={() => onChange(!on)} />;
}

export function Field({ label, hint, children }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode }) {
  return <label className="n-field"><span>{label}</span>{children}{hint ? <small>{hint}</small> : null}</label>;
}
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} {...rest} className={`n-input ${className ?? ""}`} />;
});
export const TextArea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea({ className, ...rest }, ref) {
  return <textarea ref={ref} {...rest} className={`n-input ${className ?? ""}`} />;
});
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...rest }, ref) {
  return <select ref={ref} {...rest} className={`n-input ${className ?? ""}`} />;
});
export function SearchField({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return <label className="n-search"><Icon name="search" /><input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} /></label>;
}

export function Pill({ tone, children }: { tone?: "orange" | "green" | "blue" | "purple" | "red" | undefined; children: React.ReactNode }) {
  return <span className={`n-pill ${tone ?? ""}`}>{children}</span>;
}
export function Stat({ value, label }: { value: React.ReactNode; label: React.ReactNode }) {
  return <div className="n-stat"><strong>{value}</strong><span>{label}</span></div>;
}
export function Bar({ value, thin, color, label }: { value: number; thin?: boolean; color?: string | undefined; label?: string | undefined }) {
  const percent = Math.max(0, Math.min(100, value));
  return <span className={`n-bar ${thin ? "thin" : ""}`} role={label ? "progressbar" : undefined} aria-label={label} aria-valuenow={label ? Math.round(percent) : undefined}><i style={{ width: `${percent}%`, ...(color ? { background: color } : {}) }} /></span>;
}
export function Empty({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) {
  return <div className="n-empty"><strong>{title}</strong>{children}</div>;
}
export function Note({ tone, children, role }: { tone?: "bad" | "warn" | "good" | undefined; children: React.ReactNode; role?: string }) {
  return <div className={`n-note ${tone ?? ""}`} role={role ?? (tone === "bad" ? "alert" : undefined)}>{children}</div>;
}
export function Loading({ rows = 3 }: { rows?: number }) {
  return <div className="n-stack" role="status" aria-label={t("common.loading")}>{Array.from({ length: rows }, (_, index) => <div key={index} className="n-skel" style={{ width: `${100 - index * 8}%` }} />)}</div>;
}
export function Failed({ children, onRetry }: { children: React.ReactNode; onRetry?: () => void }) {
  return <Note tone="bad"><span className="n-line">{children}{onRetry ? <Button size="small" tone="line" onClick={onRetry}>{t("common.tryAgain")}</Button> : null}</span></Note>;
}
export function More({ title, children, open }: { title: React.ReactNode; children: React.ReactNode; open?: boolean }) {
  // The inside mounts on first opening, so a closed part loads nothing, and stays mounted after that.
  const [seen, setSeen] = React.useState(Boolean(open));
  return <details className="n-details" open={open} onToggle={(event) => { if (event.currentTarget.open) setSeen(true); }}><summary>{title}</summary><div className="n-stack" style={{ paddingBottom: 12 }}>{seen && children}</div></details>;
}

/** Loads something for a panel: value, a plain error, and reload. A newer load wins over an older one. */
export function useLoad<T>(load: () => Promise<T>, deps: React.DependencyList, options: {
  /** false for a load that must only happen when asked: it costs money, calls another company or resets what is typed. */
  live?: boolean;
  /** For a list with "older" pages: how a fresh first page joins what is shown. */
  merge?: (shown: T, fresh: T) => T;
} = {}): { data: T | null; error: string | null; loading: boolean; reload: () => Promise<void>; setData: React.Dispatch<React.SetStateAction<T | null>> } {
  const [data, put] = React.useState<T | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const turn = React.useRef(0);
  const writes = React.useRef(0);
  const loadRef = React.useRef(load);
  loadRef.current = load;
  const optionsRef = React.useRef(options);
  optionsRef.current = options;
  const setData = React.useCallback((next: React.SetStateAction<T | null>) => { writes.current++; put(next); }, []);
  const reload = React.useCallback(async () => {
    const mine = ++turn.current;
    setLoading(true);
    try {
      const next = await loadRef.current();
      if (mine === turn.current) { put(next); setError(null); }
    } catch (cause) {
      if (mine === turn.current) setError(plainError(cause));
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller names what the load depends on.
  React.useEffect(() => { put(null); setError(null); void reload(); return () => { turn.current++; }; }, deps);
  // On a canvas, read again without a spinner. A failure or a change made here in the meantime leaves what is shown.
  const tick = React.useContext(LiveTick);
  const seen = React.useRef(tick);
  const reading = React.useRef(false);
  React.useEffect(() => {
    if (seen.current === tick) return;
    seen.current = tick;
    if (optionsRef.current.live === false || reading.current) return;
    const mine = turn.current, wrote = writes.current;
    reading.current = true;
    loadRef.current().then((fresh) => {
      if (mine !== turn.current || wrote !== writes.current) return;
      setError(null);
      put((shown) => {
        const merge = optionsRef.current.merge;
        const next = shown !== null && merge ? merge(shown, fresh) : fresh;
        return sameData(shown, next) ? shown : next;
      });
    }).catch(() => {}).finally(() => { reading.current = false; });
  }, [tick]);
  return { data, error, loading, reload, setData };
}
export function plainError(cause: unknown, fallback = t("chat.error.generic")): string {
  const text = cause instanceof Error ? cause.message : "";
  // Server codes and bare status lines mean nothing to a person.
  return text && text.length < 240 && !/^\w+_\w+$|^Request failed \(\d+\)|JWT|Authorization header|^HTTP \d+/i.test(text) ? text : fallback;
}

/** Closes on Escape, on a click outside, and gives focus back. */
export function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement>) {
  const closeRef = React.useRef(close);
  closeRef.current = close;
  React.useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); closeRef.current(); before?.focus?.(); } };
    const down = (event: PointerEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) closeRef.current(); };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", down); };
  }, [open, ref]);
}

export type MenuItem = { label: string; icon?: IconName; onSelect: () => void; bad?: boolean; disabled?: boolean };
export function Menu({ label, items, icon = "more", align = "right", up }: { label: string; items: Array<MenuItem | false | null | undefined>; icon?: IconName; align?: "left" | "right"; /** Opens above its button, for one at the foot of the screen. */ up?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLSpanElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const shown = items.filter((item): item is MenuItem => Boolean(item));
  if (shown.length === 0) return null;
  return (
    <span ref={ref} style={{ position: "relative", display: "inline-flex" }}>
      <IconButton icon={icon} label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)} />
      {open && (
        <div className="n-menu" role="menu" style={{ [up ? "bottom" : "top"]: "calc(100% + 6px)", [align === "left" ? "insetInlineStart" : "insetInlineEnd"]: 0 }}>
          {shown.map((item) => (
            <button key={item.label} type="button" role="menuitem" className={item.bad ? "bad" : ""} disabled={item.disabled} onClick={() => { setOpen(false); ref.current?.querySelector("button")?.focus(); item.onSelect(); }}>
              {item.icon && <Icon name={item.icon} />}{item.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

export function Dialog({ title, onClose, children, wide, label }: { title?: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean; label?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
  const id = React.useId();
  React.useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const box = ref.current;
    const focusable = () => Array.from(box?.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]') ?? []);
    (box?.querySelector<HTMLElement>("[autofocus],input,textarea,select") ?? focusable()[0] ?? box)?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); closeRef.current(); return; }
      if (event.key !== "Tab") return;
      const list = focusable();
      const first = list[0], last = list[list.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("keydown", key, true); before?.focus?.(); };
  }, []);
  return createPortal(
    <div className="n-scrim" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={ref} className={`n-dialog ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" tabIndex={-1} {...(title ? { "aria-labelledby": id } : { "aria-label": label })}>
        {title ? <h2 id={id}>{title}</h2> : null}{children}
      </div>
    </div>, document.body);
}

export interface ConfirmOptions { title: string; text?: React.ReactNode; yes: string; no?: string; red?: boolean; typeToConfirm?: string; run: () => Promise<void> | void }

/** Only for things that are hard to undo, or that touch other people, money or the web. */
function ConfirmDialog({ ask, onClose }: { ask: ConfirmOptions; onClose: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [typed, setTyped] = React.useState("");
  return (
    <Dialog title={ask.title} onClose={onClose}>
      {ask.text ? <div className="n-lead">{ask.text}</div> : null}
      {ask.typeToConfirm ? <Field label={t("common.typeToConfirm", { word: ask.typeToConfirm })}><Input value={typed} onChange={(event) => setTyped(event.target.value)} /></Field> : null}
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-dialog-end">
        <Button size="big" onClick={onClose} disabled={busy}>{ask.no ?? t("common.notNow")}</Button>
        <Button size="big" tone={ask.red ? "red" : "dark"} busy={busy} disabled={Boolean(ask.typeToConfirm) && typed.trim() !== ask.typeToConfirm}
          onClick={async () => { setBusy(true); setError(""); try { await ask.run(); onClose(); } catch (cause) { setError(plainError(cause)); setBusy(false); } }}>{ask.yes}</Button>
      </div>
    </Dialog>
  );
}

interface Say { text: string; undo?: (() => void) | undefined }
const Feedback = React.createContext<{ say: (text: string, undo?: () => void) => void; confirm: (ask: ConfirmOptions) => void } | null>(null);

export function FeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = React.useState<Say | null>(null);
  const [ask, setAsk] = React.useState<ConfirmOptions | null>(null);
  React.useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.undo ? 8000 : 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const value = React.useMemo(() => ({ say: (text: string, undo?: () => void) => setToast({ text, undo }), confirm: (next: ConfirmOptions) => setAsk(next) }), []);
  return (
    <Feedback.Provider value={value}>
      {children}
      {toast && <div className="n-toast" role="status">{toast.text}{toast.undo ? <button type="button" onClick={() => { toast.undo?.(); setToast(null); }}>{st("shell.undo")}</button> : <span style={{ width: 8 }} />}</div>}
      {ask && <ConfirmDialog key={ask.title} ask={ask} onClose={() => setAsk(null)} />}
    </Feedback.Provider>
  );
}
/** `say(t("t.saved"))` or `say("Schedule paused", undo)`; `confirm({...})` for the few things that need a yes. */
export function useFeedback() {
  const value = React.useContext(Feedback);
  if (!value) throw new Error("useFeedback needs FeedbackProvider");
  return value;
}

export function useIsPhone(): boolean {
  const [phone, setPhone] = React.useState(false);
  React.useEffect(() => {
    const media = window.matchMedia("(max-width: 899px)");
    const sync = () => setPhone(media.matches);
    sync(); media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return phone;
}
