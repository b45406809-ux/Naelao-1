"use client";

// Phone chat chrome from the "Live plan · mobile" boards MChat / MChatTabs
// (docs/research/live-plan-ui-plan.md, LP4 mobile): a pill tab strip (Chat + the chat's open
// workspace tabs), an optional plan strip, and the "This chat" options sheet that holds both plus
// colour, Lock tab order and a grouped picker (owner request: the header stays clean and the
// top-right ⋯ opens the sheet). Rendered by Chat only below 900 px.

import { BOT_COLORS, type BotColor } from "@/lib/bot-color";
import * as React from "react";

export interface MobileChatTab {
  key: string;
  label: string;
}

export interface MobilePlanStep {
  label: string;
  state: "done" | "now" | "next";
}

export interface TabCatalogItem {
  key: string;
  label: string;
  hint: string;
  icon: keyof typeof ICONS;
}

export interface TabCatalogGroup {
  title: string;
  items: TabCatalogItem[];
}

const ICONS = {
  file: (
    <>
      <path d="M4.5 2.5h6l3 3v10h-9z" />
      <path d="M10.5 2.5v3h3M6.5 9h5M6.5 12h5" />
    </>
  ),
  folder: (
    <path d="M2.5 5A1.5 1.5 0 0 1 4 3.5h3l1.5 2H14A1.5 1.5 0 0 1 15.5 7v6.5A1.5 1.5 0 0 1 14 15H4a1.5 1.5 0 0 1-1.5-1.5z" />
  ),
  tasks: <path d="M3 5l1.5 1.5L7 4M3 11l1.5 1.5L7 10M9.5 5.5h6M9.5 11.5h6" />,
  memory: (
    <path d="M9 4a3 3 0 0 0-5.5 1.7A2.8 2.8 0 0 0 4 11a3 3 0 0 0 5 2.5M9 4a3 3 0 0 1 5.5 1.7A2.8 2.8 0 0 1 14 11a3 3 0 0 1-5 2.5M9 4v9.5" />
  ),
  inbox: (
    <>
      <path d="M2.5 10l2-6h9l2 6v4a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 14z" />
      <path d="M2.5 10h4l1 2h3l1-2h4" />
    </>
  ),
  clock: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M9 5.5V9l2.5 1.5" />
    </>
  ),
  helpers: (
    <>
      <circle cx="6.5" cy="6.5" r="2.5" />
      <circle cx="12.5" cy="8" r="2" />
      <path d="M2.5 15a4 4 0 0 1 8 0M10.5 14.5a3 3 0 0 1 5 0" />
    </>
  ),
  spark: (
    <path d="M9 2.5l1.6 4.4 4.4 1.6-4.4 1.6L9 14.5l-1.6-4.4L3 8.5l4.4-1.6z" />
  ),
  channels: (
    <>
      <path d="M3 4.5h12v7H8l-3.5 3v-3H3z" />
    </>
  ),
  code: <path d="M6.5 5L3 9l3.5 4M11.5 5L15 9l-3.5 4" />,
  gauge: (
    <>
      <path d="M3 13a6 6 0 1 1 12 0" />
      <path d="M9 13l3-4" />
    </>
  ),
  plug: (
    <path d="M6.5 2.5v3M11.5 2.5v3M4.5 5.5h9v3a4.5 4.5 0 0 1-9 0zM9 13v2.5" />
  ),
  chat: <path d="M3 4.5h12v8H8l-3.5 3v-3H3z" />,
  chart: <path d="M3 15V9M7.5 15V5M12 15v-4M15.5 15H2.5" />,
} as const;

function TabIcon({
  name,
  size = 15,
}: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      aria-hidden="true"
      style={{ flex: "none" }}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {ICONS[name]}
      </g>
    </svg>
  );
}

/** The picker catalog: each design card mapped to the workspace tab that already exists. Cards whose
 *  tab is not available in this chat are left out, so nothing in the sheet leads nowhere. */
export const MOBILE_TAB_CATALOG: TabCatalogGroup[] = [
  {
    title: "Everyday",
    items: [
      {
        key: "files",
        label: "Files",
        hint: "Briefs, quotes and uploads",
        icon: "folder",
      },
      {
        key: "artifacts",
        label: "Brief",
        hint: "What it made for you",
        icon: "file",
      },
      {
        key: "tasks",
        label: "Tasks",
        hint: "What this bot is doing next",
        icon: "tasks",
      },
      {
        key: "memory",
        label: "Memory",
        hint: "What it remembers about you",
        icon: "memory",
      },
      {
        key: "notifications",
        label: "Inbox",
        hint: "Alerts, emails and mentions",
        icon: "inbox",
      },
      {
        key: "knowledge",
        label: "Knowledge",
        hint: "Documents its bots can search",
        icon: "folder",
      },
      {
        key: "apps",
        label: "Apps",
        hint: "Accounts its bots can use",
        icon: "folder",
      },
      {
        key: "threads",
        label: "Chats",
        hint: "Other chats with this bot",
        icon: "chat",
      },
    ],
  },
  {
    title: "Automate",
    items: [
      {
        key: "crons",
        label: "Schedules",
        hint: "Daily runs and check-ins",
        icon: "clock",
      },
      {
        key: "heartbeats",
        label: "Check-ins",
        hint: "Runs that did real work",
        icon: "clock",
      },
      {
        key: "sub-agents",
        label: "Helpers",
        hint: "Small bots it hands work to",
        icon: "helpers",
      },
      {
        key: "skills",
        label: "Skills",
        hint: "Things it knows how to do",
        icon: "spark",
      },
      {
        key: "channels",
        label: "Channels",
        hint: "Email, phone, voice, chat",
        icon: "channels",
      },
      {
        key: "connectors",
        label: "Apps",
        hint: "Connected apps it can use",
        icon: "plug",
      },
    ],
  },
  {
    title: "For builders",
    items: [
      {
        key: "model",
        label: "Model & context",
        hint: "Model, effort and context",
        icon: "gauge",
      },
      {
        key: "config",
        label: "Config",
        hint: "Instructions and rules",
        icon: "code",
      },
      {
        key: "local-machine",
        label: "Local folders",
        hint: "Folders on your computer",
        icon: "folder",
      },
      {
        key: "stats",
        label: "Stats",
        hint: "Runs, time and spend",
        icon: "chart",
      },
      {
        key: "messages",
        label: "Messages",
        hint: "Every message in a list",
        icon: "chat",
      },
      {
        key: "assistant",
        label: "Assistant",
        hint: "Ask about this chat",
        icon: "spark",
      },
      {
        key: "members",
        label: "Members",
        hint: "Who is in this space",
        icon: "helpers",
      },
    ],
  },
];

/** Phone label for a workspace tab key (falls back to the desktop label). */
export function mobileTabLabel(key: string, fallback: string): string {
  for (const group of MOBILE_TAB_CATALOG) {
    const item = group.items.find((entry) => entry.key === key);
    if (item) return item.label;
  }
  return fallback;
}

export function MobileChatTabs({
  tabs,
  active,
  color,
  onSelect,
  onAdd,
  action,
  onAction,
}: {
  tabs: MobileChatTab[];
  active: string;
  color: BotColor;
  onSelect: (key: string) => void;
  /** Omit inside the sheet, which already holds the picker and colours. */
  onAdd?: () => void;
  /** A separate sheet action, kept outside the tablist semantics. */
  action?: React.ReactNode;
  onAction?: () => void;
}) {
  const listRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-tab-key="${CSS.escape(active)}"]`
    );
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);
  return (
    <div
      className="lp-mchat-tabs"
      style={
        {
          "--lp-bot": color.hex,
          "--lp-bot-rgb": color.rgb,
        } as React.CSSProperties
      }
    >
      <div
        className="lp-mchat-tablist"
        role="tablist"
        aria-label="Chat tabs"
        ref={listRef}
      >
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active === tab.key}
            data-tab-key={tab.key}
            className={["lp-mchat-tab", active === tab.key ? "is-active" : ""]
              .filter(Boolean)
              .join(" ")}
            onClick={() => onSelect(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {action ? (
        // biome-ignore lint/a11y/useKeyWithClickEvents: the contained Invite button handles keyboard activation.
        <div className="lp-mchat-action" onClick={onAction}>
          {action}
        </div>
      ) : null}
      {onAdd ? (
        <>
      <button
        type="button"
        className="lp-mchat-round"
        aria-label="Add a tab"
        onClick={onAdd}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path
            d="M9 4v10M4 9h10"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        </svg>
      </button>
      <button
        type="button"
        className="lp-mchat-round"
        aria-label="Canvas color and lock"
        onClick={onAdd}
      >
        <span className="lp-mchat-dot" />
      </button>
        </>
      ) : null}
    </div>
  );
}

export function MobilePlanStrip({
  steps,
  color,
}: { steps: MobilePlanStep[]; color: BotColor }) {
  if (steps.length === 0) return null;
  return (
    <ol
      className="lp-mplan"
      aria-label="Plan"
      style={
        {
          "--lp-bot": color.hex,
          "--lp-bot-rgb": color.rgb,
        } as React.CSSProperties
      }
    >
      {steps.map((step, index) => (
        <li
          key={`${index}-${step.label}`}
          className={`lp-mplan-step is-${step.state}`}
          aria-current={step.state === "now" ? "step" : undefined}
        >
          <span className="lp-mplan-bar" />
          <span className="lp-mplan-label">
            {step.state === "now" ? `${step.label} · now` : step.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function MobileTabsSheet({
  open,
  onClose,
  color,
  onColor,
  locked,
  onLocked,
  openTabs,
  available,
  onToggle,
  onMove,
  children,
}: {
  /** Shown above the colours: the chat's tab switcher and plan strip. */
  children?: React.ReactNode;
  open: boolean;
  onClose: () => void;
  color: BotColor;
  onColor: (name: BotColor["name"]) => void;
  locked: boolean;
  onLocked: (locked: boolean) => void;
  /** Workspace tab keys open in this chat, in order. */
  openTabs: MobileChatTab[];
  /** Workspace tab keys this chat can show. */
  available: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onMove: (key: string, direction: -1 | 1) => void;
}) {
  const sheetRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    sheetRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  const openKeys = new Set(openTabs.map((tab) => tab.key));
  return (
    <div className="lp-msheet-layer">
      <button
        type="button"
        className="lp-msheet-backdrop"
        aria-label="Close tabs"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        className="lp-msheet"
        role="dialog"
        aria-modal="true"
        aria-label="Chat options"
        tabIndex={-1}
        style={
          {
            "--lp-bot": color.hex,
            "--lp-bot-rgb": color.rgb,
          } as React.CSSProperties
        }
      >
        <span className="lp-sheet-grip" aria-hidden="true" />
        <div className="lp-msheet-head">
          <strong>This chat</strong>
          <button type="button" className="lp-msheet-done" onClick={onClose}>
            Done
          </button>
        </div>
        {children ? <div className="lp-msheet-top">{children}</div> : null}
        <div className="lp-msheet-canvas">
          <div className="lp-msheet-colors" aria-label="Canvas colour">
            {BOT_COLORS.map((option) => (
              <button
                key={option.name}
                type="button"
                aria-pressed={option.name === color.name}
                aria-label={option.name}
                className={[
                  "lp-msheet-color",
                  option.name === color.name ? "is-active" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={
                  {
                    backgroundColor: option.hex,
                    "--lp-swatch": option.hex,
                  } as React.CSSProperties
                }
                onClick={() => onColor(option.name)}
              />
            ))}
          </div>
          <label className="lp-msheet-lock">
            <svg width="14" height="14" viewBox="0 0 18 18" aria-hidden="true">
              <g
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="4" y="8" width="10" height="7.5" rx="2" />
                <path
                  d={
                    locked
                      ? "M6 8V6a3 3 0 0 1 6 0v2"
                      : "M6 8V6a3 3 0 0 1 5.6-1.5"
                  }
                />
              </g>
            </svg>
            Lock tab order
            <input
              type="checkbox"
              checked={locked}
              onChange={(event) => onLocked(event.target.checked)}
            />
            <span className="lp-switch" aria-hidden="true" />
          </label>
        </div>
        <div className="lp-msheet-scroll">
          {!locked && openTabs.length > 0 && (
            <section aria-label="Your tabs">
              <span className="lp-msheet-group">Your tabs</span>
              <ul className="lp-msheet-order">
                {openTabs.map((tab, index) => (
                  <li key={tab.key}>
                    <span>{tab.label}</span>
                    <button
                      type="button"
                      aria-label={`Move ${tab.label} left`}
                      disabled={index === 0}
                      onClick={() => onMove(tab.key, -1)}
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${tab.label} right`}
                      disabled={index === openTabs.length - 1}
                      onClick={() => onMove(tab.key, 1)}
                    >
                      ›
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${tab.label} tab`}
                      onClick={() => onToggle(tab.key)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {MOBILE_TAB_CATALOG.map((group) => {
            const items = group.items.filter((item) => available.has(item.key));
            if (items.length === 0) return null;
            return (
              <section key={group.title} aria-label={group.title}>
                <span className="lp-msheet-group">{group.title}</span>
                <div className="lp-msheet-grid">
                  {items.map((item) => {
                    const selected = openKeys.has(item.key);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        aria-pressed={selected}
                        // Locked keeps the tab set as it is: open tabs can't be taken away.
                        disabled={selected && locked}
                        className={[
                          "lp-msheet-card",
                          selected ? "is-selected" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() => onToggle(item.key)}
                      >
                        <span className="lp-msheet-icon">
                          <TabIcon name={item.icon} />
                        </span>
                        <span className="lp-msheet-text">
                          <strong>{item.label}</strong>
                          <span>{item.hint}</span>
                        </span>
                        {selected && (
                          <span className="lp-msheet-check" aria-hidden="true">
                            ✓
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
