"use client";

// The board beside the chat: one main panel, up to three under it. Unlock it to swap, add or hide panels, or move the chat.

import * as React from "react";
import { useBotCanvasPrefs } from "@/lib/bot-canvas-prefs";
import { t } from "@/lib/i18n/screens/shell";
import { Icon } from "../icons";
import { Button, IconButton, Loading, Note, useDismiss, useIsPhone } from "../kit";
import { LiveTick, LiveWork } from "../live";
import { PANELS, PANEL_SECTIONS, isPanelId, panelComponent, panelsFor, type PanelId, type PanelProps } from "../panels/registry";

export const ACCENTS = ["none", "orange", "teal", "blue", "green", "purple"] as const;
export type Accent = (typeof ACCENTS)[number];
const MAX_PANELS = 4;
const CHAT_WIDTH = { min: 320, max: 640, start: 392 };

interface Saved { panels: PanelId[]; side: "left" | "right"; locked: boolean; width: number; accent: Accent }
export type CanvasState = ReturnType<typeof useCanvas>;

/** The layout of one bot's, project's or #session's canvas, kept in this browser. */
export function useCanvas(key: string, home: "space" | "bot" | "project", start: PanelId[], accent: Accent) {
  const { prefs, update } = useBotCanvasPrefs(key);
  const startKey = start.join(",");
  const saved = React.useMemo<Saved>(() => {
    const raw = (prefs.canvas ?? {}) as Partial<Saved>;
    const panels = Array.isArray(raw.panels) ? raw.panels.filter(isPanelId).slice(0, MAX_PANELS) : [];
    return {
      panels: panels.length ? panels : startKey.split(",") as PanelId[], side: raw.side === "left" ? "left" : "right", locked: raw.locked !== false,
      width: typeof raw.width === "number" ? Math.min(CHAT_WIDTH.max, Math.max(CHAT_WIDTH.min, raw.width)) : CHAT_WIDTH.start,
      accent: raw.accent && ACCENTS.includes(raw.accent) ? raw.accent : accent,
    };
  }, [prefs.canvas, startKey, accent]);
  const set = React.useCallback((patch: Partial<Saved>) => update({ canvas: { ...saved, ...patch } }), [saved, update]);
  const toggle = (id: PanelId) => {
    if (saved.panels.includes(id)) { if (saved.panels.length > 1) set({ panels: saved.panels.filter((item) => item !== id) }); return; }
    // The board is full: the last panel makes room, the main one stays.
    set({ panels: [...saved.panels.slice(0, MAX_PANELS - 1), id] });
  };
  const swap = (a: string, b: string) => {
    if (a === b) return;
    if (a === "chat" || b === "chat") { set({ side: saved.side === "left" ? "right" : "left" }); return; }
    set({ panels: saved.panels.map((item) => item === a ? b as PanelId : item === b ? a as PanelId : item) });
  };
  return { ...saved, home, set, toggle, swap, 
    // Asking for a panel puts it in the main place, where all of it shows. What was there moves down.
    open: (id: PanelId) => { if (saved.panels[0] !== id) set({ panels: [id, ...saved.panels.filter((item) => item !== id)].slice(0, MAX_PANELS) }); }, reset: () => update({ canvas: undefined }) };
}

export function CanvasControls({ canvas }: { canvas: CanvasState }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLSpanElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  return (
    <>
      <span className="n-colors n-desk" role="group" aria-label={t("shell.canvas.colour")}>
        {ACCENTS.map((name) => <button key={name} type="button" className={name === "none" ? "none" : ""} aria-label={t(`shell.color.${name}`)} aria-pressed={canvas.accent === name} style={name === "none" ? undefined : { background: `rgb(var(--c-${name}))`, "--dot": `rgb(var(--c-${name}))` } as React.CSSProperties} onClick={() => canvas.set({ accent: name })} />)}
      </span>
      <span ref={ref} className="n-desk" style={{ position: "relative" }}>
        <Button tone="card" icon="plus" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{t("shell.canvas.tabs")}</Button>
        {open && <PanelPicker canvas={canvas} />}
      </span>
      <Button tone="card" className="n-desk" icon={canvas.locked ? "lock" : "unlock"} aria-pressed={!canvas.locked} onClick={() => canvas.set({ locked: !canvas.locked })}>{t(canvas.locked ? "shell.canvas.locked" : "shell.canvas.doneMoving")}</Button>
    </>
  );
}

export function PanelPicker({ canvas, onPick }: { canvas: CanvasState; onPick?: (id: PanelId) => void }) {
  const offered = panelsFor(canvas.home);
  return (
    <div className="n-picker" role="dialog" aria-label={t("shell.canvas.add")} style={{ "--rgb": `var(--c-${canvas.accent === "none" ? "slate" : canvas.accent})` } as React.CSSProperties}>
      <strong style={{ fontSize: 15 }}>{t("shell.canvas.add")}</strong>
      <span className="n-grey n-small">{t("shell.canvas.addHint")}</span>
      {PANEL_SECTIONS.map((section) => {
        const items = offered.filter((id) => PANELS[id].section === section.id);
        return items.length ? <div key={section.id}><span className="n-caps" style={{ display: "block", marginTop: 14 }}>{section.label}</span>
          <div className="n-picker-grid">{items.map((id) => <button key={id} type="button" aria-pressed={canvas.panels.includes(id)} onClick={() => { canvas.toggle(id); onPick?.(id); }}><span className="ic"><Icon name={PANELS[id].icon} size={17} /></span><span><strong>{PANELS[id].label}</strong><small>{PANELS[id].blurb}</small></span></button>)}</div></div> : null;
      })}
      <Button size="small" onClick={canvas.reset} style={{ marginTop: 12, alignSelf: "flex-start" }}>{t("shell.canvas.reset")}</Button>
    </div>
  );
}

class PanelGuard extends React.Component<{ name: string; children: React.ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  override componentDidCatch(error: unknown) { console.error("panel failed", this.props.name, error); }
  override render() { return this.state.broken ? <Note tone="bad"><span className="n-line">{t("shell.canvas.panelFailed", { name: this.props.name })}<Button size="small" tone="line" onClick={() => this.setState({ broken: false })}>{t("shell.tryAgain")}</Button></span></Note> : this.props.children; }
}

const PanelBody = React.memo(function PanelBody({ id, ...props }: PanelProps & { id: PanelId }) {
  const Panel = panelComponent(id);
  return <PanelGuard name={PANELS[id].label}><React.Suspense fallback={<Loading />}><Panel {...props} /></React.Suspense></PanelGuard>;
});

export function Canvas({ canvas, chat, panelProps, view, live, worked }: { canvas: CanvasState; chat: React.ReactNode; panelProps: Omit<PanelProps, "small">; view: "chat" | "canvas"; live: number; worked: number }) {
  const phone = useIsPhone();
  const root = React.useRef<HTMLDivElement>(null);
  const [held, setHeld] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const [width, setWidth] = React.useState(canvas.width);
  React.useEffect(() => setWidth(canvas.width), [canvas.width]);
  React.useEffect(() => { if (canvas.locked) { setHeld(null); setOver(null); } }, [canvas.locked]);
  const slotAt = (x: number, y: number) => document.elementsFromPoint(x, y).map((node) => (node as HTMLElement).closest<HTMLElement>("[data-slot]")).find((node) => node && root.current?.contains(node))?.dataset.slot ?? null;

  const handle = (slot: string, label: string) => canvas.locked || phone ? null : (
    <>
      <button type="button" className="n-panel-move" aria-label={t(held && held !== slot ? "shell.canvas.swapWith" : "shell.canvas.move", { label })} aria-pressed={held === slot} style={held === slot ? { background: "var(--ink-bg)", color: "var(--on-ink)" } : undefined}
        onPointerDown={(event) => {
          const button = event.currentTarget, startX = event.clientX, startY = event.clientY;
          let moved = false;
          button.setPointerCapture(event.pointerId);
          const move = (next: PointerEvent) => { if (Math.hypot(next.clientX - startX, next.clientY - startY) > 6) moved = true; if (moved) { setHeld(slot); setOver(slotAt(next.clientX, next.clientY)); } };
          const up = (next: PointerEvent) => {
            button.removeEventListener("pointermove", move); button.removeEventListener("pointerup", up); button.removeEventListener("pointercancel", up);
            if (!moved) return;
            const target = next.type === "pointerup" ? slotAt(next.clientX, next.clientY) : null;
            button.dataset.dragged = "1"; setHeld(null); setOver(null);
            if (target && target !== slot) canvas.swap(slot, target);
          };
          button.addEventListener("pointermove", move); button.addEventListener("pointerup", up); button.addEventListener("pointercancel", up);
        }}
        onClick={(event) => {
          if (event.currentTarget.dataset.dragged) { delete event.currentTarget.dataset.dragged; return; }
          if (held && held !== slot) { canvas.swap(held, slot); setHeld(null); } else setHeld(held === slot ? null : slot);
        }}><Icon name="grip" size={14} /></button>
      {slot !== "chat" && canvas.panels.length > 1 && <button type="button" className="n-panel-hide" aria-label={t("shell.canvas.hide", { label })} onClick={() => canvas.toggle(slot as PanelId)}><Icon name="close" size={12} /></button>}
    </>);
  const mark = (slot: string): React.CSSProperties | undefined => over === slot && held !== slot ? { outlineStyle: "solid" } : held === slot ? { opacity: .75 } : undefined;
  const [main, ...under] = canvas.panels;
  const panel = (id: PanelId, small: boolean) => (
    <section key={id} className={`n-panel ${small ? "small" : ""}`} data-slot={id} data-panel={id} aria-label={PANELS[id].label} style={mark(id)}>{handle(id, PANELS[id].label)}<div className="n-panel-body"><PanelBody id={id} {...panelProps} small={small && !phone} /></div></section>);
  const chatSlot = <section key="chat" className="n-panel chat" data-slot="chat" aria-label={t("shell.chat")} style={mark("chat")}>{handle("chat", t("shell.chat"))}{chat}</section>;
  const board = <LiveTick.Provider key="board" value={live}><LiveWork.Provider value={worked}><div className="n-col" style={{ gridTemplateRows: under.length ? "minmax(0,1.35fr) minmax(0,1fr)" : "minmax(0,1fr)" }}>{main && panel(main, false)}{under.length > 0 && <div className="n-under">{under.map((id) => panel(id, true))}</div>}</div></LiveWork.Provider></LiveTick.Provider>;
  const left = canvas.side === "left";
  const split = <div key="split" className="n-split" role="separator" aria-orientation="vertical" aria-label={t("shell.canvas.chatWidth")} aria-valuemin={CHAT_WIDTH.min} aria-valuemax={CHAT_WIDTH.max} aria-valuenow={width} tabIndex={0}
    onKeyDown={(event) => { const step = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0; if (step) { event.preventDefault(); canvas.set({ width: width + (left ? -step : step) }); } }}
    onPointerDown={(event) => {
      const bar = event.currentTarget, from = event.clientX, before = width;
      let now = before;
      bar.setPointerCapture(event.pointerId);
      const move = (next: PointerEvent) => { now = Math.min(CHAT_WIDTH.max, Math.max(CHAT_WIDTH.min, before + (left ? next.clientX - from : from - next.clientX))); setWidth(now); };
      const up = () => { bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); bar.removeEventListener("pointercancel", up); canvas.set({ width: now }); };
      bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up); bar.addEventListener("pointercancel", up);
    }} />;
  const chatColumn = `minmax(0, ${width}px)`;
  return (
    <div ref={root} className={["n-canvas", canvas.accent !== "none" ? "tinted" : "", canvas.locked || phone ? "" : "free", view === "chat" ? "show-chat" : "show-canvas"].filter(Boolean).join(" ")}
      style={{ gridTemplateColumns: left ? `${chatColumn} 24px minmax(0,1fr)` : `minmax(0,1fr) 24px ${chatColumn}`, columnGap: 0, ...(canvas.accent !== "none" ? { "--rgb": `var(--c-${canvas.accent})` } : {}) } as React.CSSProperties}>
      {left ? [chatSlot, split, board] : [board, split, chatSlot]}
    </div>
  );
}

export function PhoneBar({ canvas, view, setView, waiting }: { canvas: CanvasState; view: "chat" | "canvas"; setView: (view: "chat" | "canvas") => void; waiting?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  return (
    <div ref={ref} className="n-phone-bar">
      <div className="n-phone-seg n-glass" role="group" aria-label={t("shell.canvas.show")}>
        <button type="button" aria-pressed={view === "chat"} onClick={() => setView("chat")}><Icon name="chat" size={20} /><span>{t("shell.chat")}{waiting ? " •" : ""}</span></button>
        <button type="button" aria-pressed={view === "canvas"} onClick={() => setView("canvas")}><Icon name="board" size={20} />{t("shell.canvas.canvas")}</button>
      </div>
      <button type="button" className="n-phone-tabs n-glass" aria-label={t("shell.canvas.add")} aria-expanded={open} onClick={() => setOpen((value) => !value)}><Icon name="tabs" size={22} /></button>
      {open && <PanelPicker canvas={canvas} onPick={() => { setView("canvas"); setOpen(false); }} />}
      {open && <span className="n-sr"><IconButton icon="close" label={t("shell.close")} onClick={() => setOpen(false)} /></span>}
    </div>
  );
}
