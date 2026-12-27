"use client";

// Live plan UI chat canvas (plan slices LP4 one-bot chat and LP5 group chat).
//
// The chat opens as a bot-coloured canvas of white cards: the deliverable and the chat for one
// bot, or the chat, the shared task board and the members for a group. The layout starts locked.
// Unlocking shows a dotted grid and lets the person drag cards (between the two columns, and
// picked tabs within their row), resize the column split and card heights, hide cards and reset.
// + Tabs opens a 2-column picker of 14 side panels; up to three land as cards under the main card.
//
// Below 900 px the canvas steps aside: a one-bot chat shows only the Chat card (the phone strip
// and tabs sheet inside Chat own that screen) and a group shows a Chat / Tasks / Members switcher.
// Card bodies render through portals into host nodes that move between cards, so dragging the
// Chat card to the other column, or switching to the phone layout, never remounts a running chat.

import * as React from "react";
import { createPortal } from "react-dom";
import "@/app/live-canvas.css";
import { BOT_COLORS, botColor, botColorByName, initialOf, type BotColor } from "@/lib/bot-color";
import {
  CANVAS_TABS,
  CANVAS_TAB_GROUPS,
  MAX_CANVAS_TABS,
  clampSplit,
  hideSlot,
  moveSlot,
  moveTab,
  resetLayout,
  resizeSlot,
  sanitizeLayout,
  shiftSlot,
  toggleTab,
  visibleSlots,
  type CanvasKind,
  type CanvasLayout,
  type CanvasSlot,
  type CanvasTabKey,
} from "@/lib/canvas-layout";
import { readBotCanvasPrefs, useBotCanvasPrefs } from "@/lib/bot-canvas-prefs";
import { useIsMobile } from "./MobileChrome";
import { MobileChatTabs, MobileTabsSheet } from "./MobileChatTabs";
import { LiveCanvasModelHost } from "./LiveCanvasModelSelector";

/** Colour and layout live in the shared per-bot canvas prefs record (the phone tabs read the same
 *  one, so a colour picked on one screen size shows on the other). A group uses its thread id. */
function useCanvasPrefs(kind: CanvasKind, id: string, colorSeedId: string) {
  const { prefs, update } = useBotCanvasPrefs(id);
  const layout = React.useMemo(() => sanitizeLayout(kind, prefs.layout), [kind, prefs.layout]);
  const color = (prefs.color && botColorByName(prefs.color)) || botColor(colorSeedId);
  const layoutRef = React.useRef(layout);
  layoutRef.current = layout;
  const setLayout = React.useCallback((change: (current: CanvasLayout) => CanvasLayout) => {
    const current = sanitizeLayout(kind, readBotCanvasPrefs(id).layout);
    const next = change(current);
    if (next !== current) update({ layout: next });
  }, [id, kind, update]);
  const setColor = React.useCallback((name: BotColor["name"]) => update({ color: name }), [update]);
  return { layout, setLayout, color, setColor };
}

const ICONS: Record<CanvasTabKey | "lock" | "unlock" | "plus" | "grip" | "search", React.ReactNode> = {
  files: <path d="M4 2.5h6l4 4v9H4z M10 2.5v4h4" />,
  tasks: <path d="M3.5 5l1.5 1.5L7.5 4M9.5 5.5h5M3.5 11l1.5 1.5 2.5-2.5M9.5 11.5h5" />,
  apps: <path d="M3 3h5v5H3z M10 3h5v5h-5z M3 10h5v5H3z M10 10h5v5h-5z" />,
  knowledge: <path d="M3 4c2-1 4-1 6 .5 2-1.5 4-1.5 6-.5v10c-2-1-4-1-6 .5-2-1.5-4-1.5-6-.5z M9 4.5v10" />,
  memory: <path d="M9 3a4.5 4.5 0 0 0-3 7.9V14h6v-3.1A4.5 4.5 0 0 0 9 3zM7 16h4" />,
  inbox: <path d="M2.5 10l2-6h9l2 6v4.5h-13zM2.5 10h4l1 2h3l1-2h4" />,
  sched: <><circle cx="9" cy="9" r="6.5" /><path d="M9 5.5V9l2.5 1.5" /></>,
  helpers: <><circle cx="6.5" cy="6.5" r="2.5" /><circle cx="12.5" cy="8" r="2" /><path d="M2 15c.5-2.5 2.3-4 4.5-4s4 1.5 4.5 4M11 15c.3-1.7 1.2-3 3-3 1 0 1.7.4 2 1" /></>,
  skills: <path d="M9 2.5l1.9 4 4.3.5-3.2 3 .9 4.3L9 12.1l-3.9 2.2.9-4.3-3.2-3 4.3-.5z" />,
  channels: <path d="M3 4.5h12v8H8l-3.5 3v-3H3z" />,
  terminal: <><rect x="2.5" y="3.5" width="13" height="11" rx="2" /><path d="M5.5 7.5l2 1.5-2 1.5M9.5 11h3" /></>,
  code: <path d="M6.5 5L2.5 9l4 4M11.5 5l4 4-4 4" />,
  computer: <><rect x="2.5" y="3" width="13" height="9" rx="1.5" /><path d="M6.5 15.5h5M9 12v3.5" /></>,
  local: <path d="M2.5 5a1.5 1.5 0 0 1 1.5-1.5h3l1.5 2H14a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 14 14.5H4A1.5 1.5 0 0 1 2.5 13z" />,
  model: <><circle cx="9" cy="9" r="2.5" /><path d="M9 2.5v2M9 13.5v2M2.5 9h2M13.5 9h2M4.4 4.4l1.4 1.4M12.2 12.2l1.4 1.4M4.4 13.6l1.4-1.4M12.2 5.8l1.4-1.4" /></>,
  web: <><circle cx="9" cy="9" r="6.5" /><path d="M2.5 9h13M9 2.5c2 2 2 11 0 13M9 2.5c-2 2-2 11 0 13" /></>,
  lock: <><rect x="4" y="8" width="10" height="7" rx="1.5" /><path d="M6 8V6a3 3 0 0 1 6 0v2" /></>,
  unlock: <><rect x="4" y="8" width="10" height="7" rx="1.5" /><path d="M6 8V6a3 3 0 0 1 5.8-1" /></>,
  plus: <path d="M9 4v10M4 9h10" />,
  grip: <path d="M7 4.5h.01M11 4.5h.01M7 9h.01M11 9h.01M7 13.5h.01M11 13.5h.01" />,
  search: <><circle cx="8" cy="8" r="4.5" /><path d="M11.5 11.5L15 15" /></>,
};

function Icon({ name, size = 16 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none" }}>
      {ICONS[name]}
    </svg>
  );
}

export interface CanvasCard {
  title: string;
  /** Card body. The chat body is mounted once and kept across layout changes. */
  body: React.ReactNode;
  /** Optional element shown at the right of the card header (e.g. "Today"). */
  aside?: React.ReactNode;
  /** The chat card has no header of its own; Chat renders one. */
  bare?: boolean;
}

export interface ChatCanvasProps {
  kind: CanvasKind;
  /** Storage owner: the bot id for a one-bot chat, the thread id for a group. */
  ownerId: string;
  /** Seeds the default colour (bot id or the group's host bot id). */
  colorSeedId: string;
  title: string;
  subtitle?: string | undefined;
  /** Extra header controls (e.g. Invite bot). */
  headerActions?: React.ReactNode;
  cards: Partial<Record<Exclude<CanvasSlot, "tabs">, CanvasCard>>;
  renderTab: (key: CanvasTabKey) => React.ReactNode;
  /** The only tabs this canvas can fill; every tab when absent. */
  tabs?: ReadonlySet<CanvasTabKey>;
}

/** The design's dot order. */
const COLOR_ORDER = ["orange", "teal", "blue", "green", "purple"] as const;
const CANVAS_COLORS = COLOR_ORDER.flatMap((name) => BOT_COLORS.filter((color) => color.name === name));

const SLOT_LABEL: Record<CanvasSlot, string> = { main: "Brief", chat: "Chat", board: "Task board", members: "Members", tabs: "Tabs" };
const MOBILE_LABEL: Record<CanvasSlot, string> = { main: "Brief", chat: "Chat", board: "Tasks", members: "Members", tabs: "Tabs" };
/** Canvas tab keys ↔ the phone sheet's catalogue keys (the sheet has no builder tabs). */
const SHEET_KEY: Partial<Record<CanvasTabKey, string>> = {
  files: "files", knowledge: "knowledge", apps: "apps", tasks: "tasks", memory: "memory", inbox: "notifications", sched: "crons",
  helpers: "sub-agents", skills: "skills", channels: "channels", local: "local-machine", model: "model",
};
const CANVAS_KEY: Record<string, CanvasTabKey> = Object.fromEntries(
  Object.entries(SHEET_KEY).map(([canvas, sheet]) => [sheet, canvas as CanvasTabKey]),
);
/** Only a Project has documents to show here; a chat that names no tabs never offers this one. */
const PROJECT_ONLY: ReadonlySet<CanvasTabKey> = new Set(["knowledge", "apps"]);
const SHEET_AVAILABLE: ReadonlySet<string> = new Set(Object.entries(SHEET_KEY).flatMap(([key, sheet]) => PROJECT_ONLY.has(key as CanvasTabKey) ? [] : [sheet]));
/** Chat's phone header ⋯ in a group dispatches this to open the canvas sheet. */
export const CANVAS_MENU_EVENT = "naelao:canvas-menu";
type DragItem = { type: "slot"; slot: CanvasSlot } | { type: "tab"; key: CanvasTabKey };

export function ChatCanvas({ kind, ownerId, colorSeedId, title, subtitle, headerActions, cards, renderTab, tabs }: ChatCanvasProps) {
  const { layout, setLayout, color, setColor } = useCanvasPrefs(kind, ownerId, colorSeedId);
  const offered = (key: CanvasTabKey) => tabs ? tabs.has(key) : !PROJECT_ONLY.has(key);
  const added = layout.added.filter(offered);
  const isMobile = useIsMobile();
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [mobileTab, setMobileTab] = React.useState<CanvasSlot | CanvasTabKey>("chat");
  // Phone group: the chat header's ⋯ (and this canvas's own ⋯ on Tasks/Members) opens the
  // "This chat" sheet with the Chat / Tasks / Members pills, colours and the tab picker (MGroup).
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const closeSheet = React.useCallback(() => setSheetOpen(false), []);
  React.useEffect(() => {
    if (kind !== "group") return;
    const open = () => setSheetOpen(true);
    window.addEventListener(CANVAS_MENU_EVENT, open);
    return () => window.removeEventListener(CANVAS_MENU_EVENT, open);
  }, [kind]);
  const [drag, setDrag] = React.useState<DragItem | null>(null);
  const [dropTarget, setDropTarget] = React.useState<string | null>(null);
  const canvasRef = React.useRef<HTMLDivElement | null>(null);
  const pickerRef = React.useRef<HTMLDivElement | null>(null);
  const [modelHost, setModelHost] = React.useState<HTMLDivElement | null>(null);
  const unlocked = !layout.locked && !isMobile;
  const hosts = React.useRef<Partial<Record<CanvasSlot, HTMLDivElement>>>({});
  const [hostsReady, setHostsReady] = React.useState(false);
  React.useEffect(() => setHostsReady(true), []);
  const hostFor = (slot: CanvasSlot): HTMLDivElement => {
    let host = hosts.current[slot];
    if (!host) {
      host = document.createElement("div");
      host.className = "lp-cv-host";
      hosts.current[slot] = host;
    }
    return host;
  };
  const attachHost = (slot: CanvasSlot) => (element: HTMLDivElement | null) => {
    if (!element) return;
    const host = hostFor(slot);
    if (host.parentElement !== element) element.appendChild(host);
  };
  const [left, right] = visibleSlots(layout);
  const noun = kind === "group" ? "group" : "chat";

  React.useEffect(() => {
    if (!pickerOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setPickerOpen(false); };
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (pickerRef.current && !pickerRef.current.contains(target) && !(target instanceof Element && target.closest("[data-canvas-picker-toggle]"))) setPickerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [pickerOpen]);

  const startSplitDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = canvasRef.current?.getBoundingClientRect();
    if (!box) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    // The canvas has 24 px padding on each side; the split is a share of the inner width.
    const move = (moveEvent: PointerEvent) => setLayout((current) => ({ ...current, split: clampSplit((moveEvent.clientX - box.left - 24) / Math.max(1, box.width - 48)) }));
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const startHeightDrag = (event: React.PointerEvent<HTMLElement>, slot: CanvasSlot, column: CanvasSlot[]) => {
    const index = column.indexOf(slot);
    const neighbour = column[index + 1] ?? column[index - 1];
    const columnEl = event.currentTarget.closest(".lp-cv-col");
    if (!neighbour || !columnEl) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const height = columnEl.getBoundingClientRect().height || 1;
    const totalGrow = column.reduce((sum, item) => sum + (layout.grow[item] ?? 1), 0);
    // Dragging the last card's handle down grows it at the expense of the card above.
    const sign = column[index + 1] ? 1 : -1;
    let lastY = event.clientY;
    const move = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientY - lastY) / height) * totalGrow;
      lastY = moveEvent.clientY;
      setLayout((current) => (sign > 0 ? resizeSlot(current, slot, neighbour, delta) : resizeSlot(current, neighbour, slot, -delta)));
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const dropOnSlot = (column: 0 | 1, before: CanvasSlot | null) => {
    if (drag?.type === "slot") setLayout((current) => moveSlot(current, drag.slot, column, before));
    setDrag(null);
    setDropTarget(null);
  };

  const dropOnTab = (before: CanvasTabKey | null) => {
    if (drag?.type === "tab") setLayout((current) => moveTab(current, drag.key, before));
    setDrag(null);
    setDropTarget(null);
  };

  const slotKeyboard = (event: React.KeyboardEvent, slot: CanvasSlot) => {
    const column: 0 | 1 = layout.columns[0].includes(slot) ? 0 : 1;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      setLayout((current) => shiftSlot(current, slot, event.key === "ArrowUp" ? -1 : 1));
    } else if ((event.key === "ArrowLeft" && column === 1) || (event.key === "ArrowRight" && column === 0)) {
      event.preventDefault();
      setLayout((current) => moveSlot(current, slot, column === 0 ? 1 : 0, null));
    }
  };

  const tabMeta = (key: CanvasTabKey) => CANVAS_TABS.find((tab) => tab.key === key) ?? CANVAS_TABS[0];

  const renderSlot = (slot: CanvasSlot, column: CanvasSlot[], columnIndex: 0 | 1) => {
    const isActiveOnMobile = isMobile && (kind === "bot" ? slot === "chat" : slot === mobileTab);
    const style: React.CSSProperties = { flexGrow: layout.grow[slot] ?? 1 };
    const dropId = `slot:${slot}`;
    const dropProps = unlocked
      ? {
          onDragOver: (event: React.DragEvent) => { if (drag?.type === "slot" && drag.slot !== slot) { event.preventDefault(); setDropTarget(dropId); } },
          onDragLeave: () => setDropTarget((current) => (current === dropId ? null : current)),
          onDrop: (event: React.DragEvent) => { event.preventDefault(); dropOnSlot(columnIndex, slot); },
        }
      : {};
    const controls = unlocked && (
      <>
        <button
          type="button"
          className="lp-cv-drag"
          draggable
          aria-label={`Drag ${SLOT_LABEL[slot]}. Arrow keys move it.`}
          onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", slot); setDrag({ type: "slot", slot }); }}
          onDragEnd={() => { setDrag(null); setDropTarget(null); }}
          onKeyDown={(event) => slotKeyboard(event, slot)}
        >
          <Icon name="grip" size={12} />
          {SLOT_LABEL[slot]}
        </button>
        {slot !== "chat" && (
          <button type="button" className="lp-cv-hide" aria-label={`Hide ${SLOT_LABEL[slot]}`} title={`Hide ${SLOT_LABEL[slot]}`} onClick={() => setLayout((current) => hideSlot(current, slot))}>×</button>
        )}
        {column.length > 1 && (
          <span
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-valuenow={Math.round((layout.grow[slot] ?? 1) * 100)}
            aria-label={`Resize ${SLOT_LABEL[slot]}. Up and down arrows change its height.`}
            className="lp-cv-resize"
            onPointerDown={(event) => startHeightDrag(event, slot, column)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              const index = column.indexOf(slot);
              const neighbour = column[index + 1] ?? column[index - 1];
              if (neighbour) setLayout((current) => resizeSlot(current, slot, neighbour, event.key === "ArrowDown" ? 0.1 : -0.1));
            }}
          />
        )}
      </>
    );

    if (slot === "tabs") {
      if (isMobile && kind === "group") {
        return (
          <React.Fragment key={slot}>
            {added.map((key) => {
              const meta = tabMeta(key);
              return (
                <section key={key} aria-label={meta.label} className="lp-cv-card lp-cv-tabcard" data-mobile-active={mobileTab === key ? "true" : undefined}>
                  <header className="lp-cv-cardhead">
                    <span className="lp-cv-tabicon"><Icon name={key} size={15} /></span>
                    <strong>{meta.label}</strong>
                  </header>
                  <div className="lp-cv-cardbody">{renderTab(key)}</div>
                </section>
              );
            })}
          </React.Fragment>
        );
      }
      return (
        <div key={slot} className={["lp-cv-tabsrow", dropTarget === dropId ? "drop" : ""].filter(Boolean).join(" ")} style={style} data-slot={slot} data-mobile-active={isActiveOnMobile ? "true" : undefined} {...dropProps}>
          {added.map((key) => {
            const meta = tabMeta(key);
            const tabDrop = `tab:${key}`;
            return (
              <section
                key={key}
                aria-label={meta.label}
                className={["lp-cv-card", "lp-cv-tabcard", dropTarget === tabDrop ? "drop" : ""].filter(Boolean).join(" ")}
                onDragOver={unlocked ? (event) => { if (drag?.type === "tab" && drag.key !== key) { event.preventDefault(); setDropTarget(tabDrop); } } : undefined}
                onDrop={unlocked ? (event) => { event.preventDefault(); dropOnTab(key); } : undefined}
              >
                <header className="lp-cv-cardhead">
                  <span className="lp-cv-tabicon"><Icon name={key} size={15} /></span>
                  <strong>{meta.label}</strong>
                  <button type="button" className="lp-cv-cardx" aria-label={`Remove ${meta.label} from canvas`} title="Remove from canvas" onClick={() => setLayout((current) => toggleTab(current, key))}>×</button>
                </header>
                <div className="lp-cv-cardbody">{renderTab(key)}</div>
                {unlocked && (
                  <button
                    type="button"
                    className="lp-cv-drag"
                    draggable
                    aria-label={`Drag ${meta.label}. Arrow keys move it.`}
                    onDragStart={(event) => { event.stopPropagation(); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", key); setDrag({ type: "tab", key }); }}
                    onDragEnd={() => { setDrag(null); setDropTarget(null); }}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                      event.preventDefault();
                      const index = layout.added.indexOf(key);
                      const target = event.key === "ArrowLeft" ? layout.added[index - 1] ?? null : layout.added[index + 2] ?? null;
                      if (event.key === "ArrowLeft" && index === 0) return;
                      setLayout((current) => moveTab(current, key, target));
                    }}
                  >
                    <Icon name="grip" size={12} />
                    {meta.label}
                  </button>
                )}
              </section>
            );
          })}
          {controls}
        </div>
      );
    }

    const card = cards[slot];
    if (!card) return null;
    return (
      <section
        key={slot}
        aria-label={card.title}
        data-slot={slot}
        data-mobile-active={isActiveOnMobile ? "true" : undefined}
        className={["lp-cv-card", `lp-cv-${slot}`, card.bare ? "bare" : "", dropTarget === dropId ? "drop" : ""].filter(Boolean).join(" ")}
        style={style}
        {...dropProps}
      >
        {!card.bare && (
          <header className="lp-cv-cardhead">
            <strong>{card.title}</strong>
            {card.aside && <span className="lp-cv-aside">{card.aside}</span>}
          </header>
        )}
        <div className="lp-cv-cardbody" ref={attachHost(slot)} />
        {controls}
      </section>
    );
  };

  const filteredTabs = CANVAS_TABS.filter((tab) => offered(tab.key)).filter((tab) => {
    const needle = query.trim().toLowerCase();
    return !needle || tab.label.toLowerCase().includes(needle) || tab.blurb.toLowerCase().includes(needle);
  });

  const picker = pickerOpen && (
    <div ref={pickerRef} className="lp-cv-picker" role="dialog" aria-label="Add a tab to the canvas">
      <div className="lp-cv-pickhead">
        <strong>Add to this {noun}</strong>
        <span>Up to {MAX_CANVAS_TABS} at a time</span>
        <button type="button" aria-label="Close" onClick={() => setPickerOpen(false)}>×</button>
      </div>
      <label className="lp-cv-search">
        <Icon name="search" size={15} />
        <span className="lp-cv-sr">Search tabs</span>
        <input type="text" placeholder="Search tabs" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {isMobile && (
        <div className="lp-cv-mobilecolors" role="group" aria-label="Canvas color">
          {CANVAS_COLORS.map((option) => (
            <button key={option.name} type="button" aria-label={`Canvas color ${option.name}`} aria-pressed={color.name === option.name} style={{ background: option.hex }} onClick={() => setColor(option.name)} />
          ))}
        </div>
      )}
      <div className="lp-cv-pickscroll">
        {CANVAS_TAB_GROUPS.map((group) => {
          const tabs = filteredTabs.filter((tab) => tab.group === group.id);
          if (tabs.length === 0) return null;
          return (
            <div key={group.id} className="lp-cv-pickgroup">
              <span className="lp-cv-eyebrow">{group.label}</span>
              <div className="lp-cv-bento">
                {tabs.map((tab) => {
                  const on = layout.added.includes(tab.key);
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      aria-pressed={on}
                      className={["lp-cv-pick", on ? "on" : "", tab.blurb ? "" : "compact"].filter(Boolean).join(" ")}
                      onClick={() => { setLayout((current) => toggleTab(current, tab.key)); if (!isMobile) setPickerOpen(false); }}
                    >
                      <span className="lp-cv-tabicon"><Icon name={tab.key} size={16} /></span>
                      <span className="lp-cv-picktext">
                        <strong>{tab.label}</strong>
                        {tab.blurb && <span>{tab.blurb}</span>}
                      </span>
                      {on && <span className="lp-cv-tick" aria-label="On canvas">✓</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
        {filteredTabs.length === 0 && <p className="lp-cv-note">No tab matches “{query}”.</p>}
      </div>
      <p className="lp-cv-note">{isMobile ? "Picked tabs open from the Tabs view. The colour applies on every screen." : "Picked tabs land under the main panel. Unlock the layout to move or resize them."}</p>
    </div>
  );

  const rootStyle = { "--cv-hex": color.hex, "--cv-rgb": color.rgb, "--cv-split": `${layout.split * 100}%`, "--cv-split-n": layout.split } as React.CSSProperties;
  // Phone: a group gets a Chat / Tasks / Members (+ picked tabs) switcher; a one-bot chat shows only its Chat card.
  const visible = new Set([...left, ...right]);
  const mobileTabs = kind === "group" ? [
    ...(["chat", "board", "members"] as const).filter((slot) => visible.has(slot)).map((key) => ({ key, label: MOBILE_LABEL[key] })),
    ...(visible.has("tabs") ? added.map((key) => ({ key, label: tabMeta(key).label })) : []),
  ] : [];
  const activeMobileTab = mobileTabs.find((tab) => tab.key === mobileTab);
  React.useEffect(() => {
    if (isMobile && kind === "group" && !activeMobileTab) setMobileTab("chat");
  }, [isMobile, kind, activeMobileTab?.key]);

  return (
    <div className={["lp-cv", `lp-cv-kind-${kind}`, unlocked ? "unlocked" : "locked", isMobile ? "mobile" : ""].filter(Boolean).join(" ")} style={rootStyle} data-testid="chat-canvas">
      {!isMobile && <header className="lp-cv-head">
        <span className="lp-cv-avatar" aria-hidden="true">{initialOf(title)}</span>
        <div className="lp-cv-titles">
          <strong>{title}</strong>
          {subtitle && <span>{subtitle}</span>}
        </div>
        <div className="lp-cv-actions">
          {!isMobile && headerActions}
          {!isMobile && (
            <span className="lp-cv-colors" role="group" aria-label="Canvas color">
              {CANVAS_COLORS.map((option) => (
                <button key={option.name} type="button" aria-label={`Canvas color ${option.name}`} aria-pressed={color.name === option.name} style={{ background: option.hex }} onClick={() => setColor(option.name)} />
              ))}
            </span>
          )}
          {unlocked && (
            <button type="button" className="lp-cv-pill soft" onClick={() => { setLayout(() => resetLayout(kind)); setPickerOpen(false); }}>Reset</button>
          )}
          {!isMobile && (
            <button
              type="button"
              data-canvas-picker-toggle
              className={["lp-cv-pill", pickerOpen ? "dark" : ""].filter(Boolean).join(" ")}
              aria-expanded={pickerOpen}
              title="Add a tab"
              onClick={() => setPickerOpen((open) => !open)}
            >
              <Icon name="plus" size={15} />
              Tabs<span className="naelao-sr-only">: add one</span>
            </button>
          )}
          {!isMobile && (
            <button
              type="button"
              className={["lp-cv-pill", unlocked ? "tint" : ""].filter(Boolean).join(" ")}
              aria-pressed={unlocked}
              onClick={() => { setLayout((current) => ({ ...current, locked: !current.locked })); setPickerOpen(false); }}
            >
              <Icon name={unlocked ? "unlock" : "lock"} size={15} />
              {unlocked ? "Lock layout" : "Layout locked"}
            </button>
          )}
          {!isMobile && picker}
        </div>
      </header>}
      {isMobile && kind === "group" && mobileTab !== "chat" && (
        <div className="lp-cv-mhead">
          <button type="button" className="lp-cv-mback" onClick={() => setMobileTab("chat")}>
            <span aria-hidden="true">‹</span> Chat
          </button>
          <strong>{activeMobileTab?.label}</strong>
          <button type="button" className="lp-cv-mmore" aria-label="Group options" aria-haspopup="dialog" onClick={() => setSheetOpen(true)}>
            <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" width="16" height="16">
              <circle cx="3.5" cy="8" r="1.4" />
              <circle cx="8" cy="8" r="1.4" />
              <circle cx="12.5" cy="8" r="1.4" />
            </svg>
          </button>
        </div>
      )}
      {isMobile && kind === "group" && (
        <MobileTabsSheet
          open={sheetOpen}
          onClose={closeSheet}
          color={color}
          onColor={setColor}
          locked={layout.locked}
          onLocked={(locked) => setLayout((current) => ({ ...current, locked }))}
          openTabs={added.flatMap((key) => (SHEET_KEY[key] ? [{ key: SHEET_KEY[key], label: tabMeta(key).label }] : []))}
          available={tabs ? new Set([...tabs].flatMap((key) => SHEET_KEY[key] ?? [])) : SHEET_AVAILABLE}
          onToggle={(key) => {
            const tab = CANVAS_KEY[key];
            if (tab) setLayout((current) => toggleTab(current, tab));
          }}
          onMove={(key, direction) => setLayout((current) => {
            const tab = CANVAS_KEY[key];
            const index = tab ? current.added.indexOf(tab) : -1;
            const target = current.added[index + direction];
            if (!tab || index < 0 || !target) return current;
            return direction < 0 ? moveTab(current, tab, target) : moveTab(current, target, tab);
          })}
        >
          <MobileChatTabs
            tabs={mobileTabs}
            active={mobileTab}
            color={color}
            onSelect={(key) => {
              setMobileTab(key as CanvasSlot | CanvasTabKey);
              closeSheet();
            }}
            action={headerActions}
            onAction={closeSheet}
          />
        </MobileTabsSheet>
      )}
      <LiveCanvasModelHost.Provider value={modelHost}>
        {hostsReady && (Object.entries(cards) as Array<[CanvasSlot, CanvasCard]>).map(([slot, card]) => (
          <React.Fragment key={slot}>{createPortal(card.body, hostFor(slot))}</React.Fragment>
        ))}
      </LiveCanvasModelHost.Provider>
      <div ref={canvasRef} className="lp-cv-canvas" aria-label={`${title} canvas`}>
        <div ref={setModelHost} className="lp-cv-model-host" data-testid="canvas-model-host" />
        <div
          className="lp-cv-col left"
          style={right.length === 0 ? { flex: "1 1 0" } : undefined}
          onDragOver={unlocked ? (event) => { if (drag?.type === "slot") event.preventDefault(); } : undefined}
          onDrop={unlocked ? (event) => { if (event.target === event.currentTarget) { event.preventDefault(); dropOnSlot(0, null); } } : undefined}
        >
          {left.map((slot) => renderSlot(slot, left, 0))}
        </div>
        {unlocked && left.length > 0 && right.length > 0 && (
          <div
            className="lp-cv-split"
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-valuenow={Math.round(layout.split * 100)}
            aria-valuemin={30}
            aria-valuemax={80}
            aria-label="Resize columns. Left and right arrows move the split."
            onPointerDown={startSplitDrag}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              setLayout((current) => ({ ...current, split: clampSplit(current.split + (event.key === "ArrowRight" ? 0.02 : -0.02)) }));
            }}
          />
        )}
        <div
          className="lp-cv-col right"
          onDragOver={unlocked ? (event) => { if (drag?.type === "slot") event.preventDefault(); } : undefined}
          onDrop={unlocked ? (event) => { if (event.target === event.currentTarget) { event.preventDefault(); dropOnSlot(1, null); } } : undefined}
        >
          {right.map((slot) => renderSlot(slot, right, 1))}
        </div>
      </div>
    </div>
  );
}
