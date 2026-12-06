"use client";

import { botColor, initialOf } from "@/lib/bot-color";
import * as React from "react";
import { LiveIcon, type LiveIconName } from "./icons";

export interface LiveNavEntry {
  key: string;
  label: string;
  icon: LiveIconName;
  badge?: number;
}

export interface LiveBotEntry {
  id: string;
  name: string;
  status?: string;
  /** Status dot: "working" (green), "needs" (orange) or idle (grey). */
  tone?: "working" | "needs" | "idle";
  active?: boolean;
  /** Live plan steps of this bot's open run, oldest first; the last is current while running. */
  liveSteps?: string[];
}

export interface LiveGroupEntry {
  threadId: string;
  botId: string;
  name: string;
  memberIds: string[];
  meta?: string;
  active?: boolean;
}

export interface LiveSpaceEntry {
  id: string;
  name: string;
  meta?: string;
}

export interface LiveSidebarProps {
  brandName: string;
  activeKey: string;
  nav: LiveNavEntry[];
  onNavigate: (key: string) => void;
  onNewSession?: () => void;
  onOpenSearch: () => void;
  bots: LiveBotEntry[];
  onOpenBot: (id: string) => void;
  onAllBots: () => void;
  groups: LiveGroupEntry[];
  onOpenGroup: (threadId: string, botId: string) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  space: {
    current: LiveSpaceEntry;
    entries: LiveSpaceEntry[];
    open: boolean;
    onToggle: () => void;
    onSwitch: (id: string) => void;
    onManage: () => void;
  };
}

const BOTS_SHOWN = 6;

function Avatar({
  id,
  name,
  size = 24,
  tone,
}: { id: string; name: string; size?: number; tone?: LiveBotEntry["tone"] }) {
  const color = botColor(id);
  return (
    <span
      className="lp-avatar"
      style={{
        width: size,
        height: size,
        background: color.hex,
        fontSize: Math.max(10, Math.round(size * 0.45)),
      }}
    >
      {initialOf(name)}
      {tone ? <span className={`lp-avatar-dot lp-dot-${tone}`} /> : null}
    </span>
  );
}

export function LiveSidebar(props: LiveSidebarProps) {
  const { collapsed, mobileOpen } = props;
  const className = [
    "lp-sidebar",
    collapsed ? "icon-only" : "",
    mobileOpen ? "mobile-open" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const bots = props.bots.slice(0, BOTS_SHOWN);
  return (
    <nav id="sidebar" className={className} aria-label="Main">
      <div className="lp-side-head">
        {collapsed ? (
          <button
            type="button"
            className="lp-brand-mark"
            aria-label="Open sidebar"
            title="Open sidebar"
            onClick={props.onToggleCollapse}
          >
            {initialOf(props.brandName).toLowerCase()}
          </button>
        ) : (
          <>
            <span className="lp-brand">{props.brandName}</span>
            <button
              type="button"
              className="lp-icon-btn lp-desktop-only"
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              onClick={props.onToggleCollapse}
            >
              <LiveIcon name="panel" />
            </button>
            <button
              type="button"
              className="lp-icon-btn lp-mobile-only"
              aria-label="Close menu"
              onClick={props.onCloseMobile}
            >
              <LiveIcon name="close" />
            </button>
          </>
        )}
      </div>

      {props.onNewSession ? (
        <button
          type="button"
          className="lp-new"
          onClick={props.onNewSession}
          aria-label="New session"
          title="New session"
        >
          <LiveIcon name="plus" />
          <span className="lp-text">New Session</span>
        </button>
      ) : null}

      <button
        type="button"
        className="lp-search-row"
        onClick={props.onOpenSearch}
        aria-label="Search or jump to"
        title="Search or jump to (⌘K)"
      >
        <LiveIcon name="search" size={16} />
        <span className="lp-text lp-search-label">Search or jump to…</span>
        <kbd className="lp-text">⌘K</kbd>
      </button>

      <div className="lp-nav">
        {props.nav.map((item) => (
          <button
            key={item.key}
            type="button"
            className={[
              "lp-nav-item",
              props.activeKey === item.key ? "is-active" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-current={props.activeKey === item.key ? "page" : undefined}
            aria-label={item.label}
            title={item.label}
            onClick={() => props.onNavigate(item.key)}
          >
            <LiveIcon name={item.icon} />
            <span className="lp-text">{item.label}</span>
            {item.badge ? (
              <span className="lp-badge" aria-label={`${item.badge} waiting`}>
                {item.badge}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {bots.length > 0 || props.groups.length > 0 ? (
        <div className="lp-section">
          <div className="lp-section-head lp-text">
            <span>Bots &amp; groups</span>
            <button type="button" className="lp-link" onClick={props.onAllBots}>
              All
            </button>
          </div>
          {bots.map((bot) => (
            <React.Fragment key={bot.id}>
            <button
              type="button"
              className={["lp-bot-row", bot.active ? "is-active" : ""]
                .filter(Boolean)
                .join(" ")}
              style={
                bot.active
                  ? { background: `rgba(${botColor(bot.id).rgb},0.10)` }
                  : undefined
              }
              onClick={() => props.onOpenBot(bot.id)}
              title={bot.status ? `${bot.name} · ${bot.status}` : bot.name}
              aria-label={bot.name}
            >
              <Avatar id={bot.id} name={bot.name} tone={bot.tone} />
              <span className="lp-bot-text lp-text">
                <strong>{bot.name}</strong>
                {bot.liveSteps?.length ? (
                  <span>Working now</span>
                ) : bot.status ? (
                  <span>{bot.status}</span>
                ) : null}
              </span>
              {bot.liveSteps?.length ? (
                <span className="lp-live-count" aria-hidden="true">
                  {bot.liveSteps.length}
                </span>
              ) : null}
            </button>
            {bot.liveSteps?.length ? (
              <ol className="lp-live-steps lp-text" aria-label={`${bot.name} live plan`}>
                {bot.liveSteps.map((label, index) => {
                  const current = index === (bot.liveSteps?.length ?? 0) - 1;
                  return (
                    <li
                      // biome-ignore lint/suspicious/noArrayIndexKey: steps are an ordered, append-only trail
                      key={`${index}-${label}`}
                      className={current ? "is-current" : "is-done"}
                      aria-current={current ? "step" : undefined}
                      style={current ? { color: botColor(bot.id).hex } : undefined}
                    >
                      <span className="lp-live-mark" aria-hidden="true">
                        {current ? "" : "✓"}
                      </span>
                      <span className="lp-live-label">{label}</span>
                    </li>
                  );
                })}
              </ol>
            ) : null}
            </React.Fragment>
          ))}
          {props.groups.map((group) => (
            <button
              key={group.threadId}
              type="button"
              className={["lp-bot-row", group.active ? "is-active" : ""]
                .filter(Boolean)
                .join(" ")}
              onClick={() => props.onOpenGroup(group.threadId, group.botId)}
              title={group.name}
              aria-label={`Group ${group.name}`}
            >
              <span className="lp-group-avatar">
                {[
                  group.memberIds[0] ?? group.botId,
                  group.memberIds[1] ?? `${group.botId}-2`,
                ].map((memberId) => (
                  <span
                    key={memberId}
                    className="lp-avatar"
                    style={{
                      width: 16,
                      height: 16,
                      background: botColor(memberId).hex,
                    }}
                  />
                ))}
              </span>
              <span className="lp-bot-text lp-text">
                <strong>{group.name}</strong>
                <span>{group.meta ?? "Group"}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="lp-side-foot">
        {props.space.open && !collapsed ? (
          <div
            className="lp-space-menu space-switcher-dropdown open"
            aria-label="Switch Space"
          >
            {props.space.entries.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-current={
                  entry.id === props.space.current.id ? "true" : undefined
                }
                className="space-item lp-space-item"
                onClick={() => props.space.onSwitch(entry.id)}
              >
                <span className="lp-space-mark">{initialOf(entry.name)}</span>
                <span className="lp-bot-text">
                  <strong>{entry.name}</strong>
                  {entry.meta ? <span>{entry.meta}</span> : null}
                </span>
              </button>
            ))}
            <button
              type="button"
              className="lp-space-manage"
              onClick={props.space.onManage}
            >
              Manage or create a Space
            </button>
          </div>
        ) : null}
        <button
          type="button"
          className="space-row lp-space-card"
          aria-expanded={props.space.open && !collapsed}
          onClick={props.space.onToggle}
          title={props.space.current.name}
        >
          <span className="lp-space-mark">
            {initialOf(props.space.current.name)}
          </span>
          <span className="lp-bot-text lp-text">
            <strong className="space-name">{props.space.current.name}</strong>
            {props.space.current.meta ? (
              <span>{props.space.current.meta}</span>
            ) : null}
          </span>
          <span className="lp-text lp-chevron">
            <LiveIcon name="chevron" size={14} />
          </span>
        </button>
        {collapsed ? (
          <button
            type="button"
            className="lp-icon-btn lp-rail-expand lp-desktop-only"
            aria-label="Expand sidebar"
            title="Expand sidebar"
            onClick={props.onToggleCollapse}
          >
            <LiveIcon name="panel" />
          </button>
        ) : null}
      </div>
    </nav>
  );
}
