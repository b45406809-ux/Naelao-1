"use client";

import { botColor, initialOf } from "@/lib/bot-color";
import { NaelaoBrand } from "@naelao/ui";
import * as React from "react";
import { LiveBotAvatar } from "./LivePage";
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
  avatarKey?: string | null | undefined;
  /** Status dot: "working" (green), "needs" (orange) or idle (grey). */
  tone?: "working" | "needs" | "idle";
  active?: boolean;
  /** Live plan steps of this bot's latest run, oldest first; the last is current while running. */
  liveSteps?: string[];
  /** True while that run is still going. */
  liveRunning?: boolean;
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
  onOpenActivity: () => void;
  /** Orange dot on the bell when something needs the person. */
  activityDot?: boolean;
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

function Avatar({ id, name, avatarKey, tone }: { id: string; name: string; avatarKey?: string | null | undefined; tone?: LiveBotEntry["tone"] }) {
  return (
    <span className="lp-avatar" aria-hidden="true" style={{ width: 24, height: 24, background: "transparent" }}>
      <LiveBotAvatar id={id} name={name} avatarKey={avatarKey} size={24} />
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
  const [openBots, setOpenBots] = React.useState<Record<string, boolean>>({});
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
            <NaelaoBrand wordmark="" size={30} />
          </button>
        ) : (
          <>
            <NaelaoBrand className="lp-brand lp-wordmark" wordmark={props.brandName.toLowerCase()} size={30} />
            <span className="lp-head-tools">
              <button
                type="button"
                className="lp-icon-btn"
                aria-label="Search or jump to"
                title="Search or jump to (⌘K)"
                onClick={props.onOpenSearch}
              >
                <LiveIcon name="search" size={16} />
              </button>
              <button
                type="button"
                className="lp-icon-btn lp-bell"
                aria-label={props.activityDot ? "Activity, something needs you" : "Activity"}
                title="Activity"
                onClick={props.onOpenActivity}
              >
                <LiveIcon name="bell" size={16} />
                {props.activityDot ? <span className="lp-bell-dot" aria-hidden="true" /> : null}
              </button>
              <button
                type="button"
                className="lp-icon-btn lp-desktop-only"
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                onClick={props.onToggleCollapse}
              >
                <LiveIcon name="panel" size={16} />
              </button>
              <button
                type="button"
                className="lp-icon-btn lp-mobile-only"
                aria-label="Close menu"
                onClick={props.onCloseMobile}
              >
                <LiveIcon name="close" size={16} />
              </button>
            </span>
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

      {collapsed ? (
        <button
          type="button"
          className="lp-search-row"
          onClick={props.onOpenSearch}
          aria-label="Search or jump to"
          title="Search or jump to (⌘K)"
        >
          <LiveIcon name="search" size={16} />
        </button>
      ) : null}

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
            // Expanded, the words shown are the name, so speech input can say what it sees. The
            // icon rail shows none, so it needs one written out.
            aria-label={collapsed ? (item.badge ? `${item.label}, ${item.badge} waiting` : item.label) : undefined}
            title={item.label}
            onClick={() => props.onNavigate(item.key)}
          >
            <LiveIcon name={item.icon} />
            <span className="lp-text">{item.label}</span>
            {item.badge ? (
              <>
                <span className="lp-badge">{item.badge}</span>
                <span className="naelao-sr-only"> waiting</span>
              </>
            ) : null}
          </button>
        ))}
      </div>

      {bots.length > 0 || props.groups.length > 0 ? (
        <div className="lp-section">
          <div className="lp-section-head lp-text">
            <span>Bots &amp; groups · live</span>
            <button type="button" className="lp-link" onClick={props.onAllBots}>
              All
            </button>
          </div>
          {bots.map((bot) => {
            const steps = bot.liveSteps ?? [];
            const open = !collapsed && (openBots[bot.id] ?? Boolean(bot.liveRunning || bot.active));
            const stepsId = `lp-steps-${bot.id}`;
            const color = botColor(bot.id);
            const subtitle = bot.liveRunning
              ? `step ${Math.max(steps.length, 1)} · working`
              : steps.length
                ? `done · ${steps.length} step${steps.length === 1 ? "" : "s"}`
                : bot.status;
            return (
              <div
                key={bot.id}
                className={["lp-bot-item", bot.active ? "is-active" : "", open ? "is-open" : ""]
                  .filter(Boolean)
                  .join(" ")}
                style={bot.active ? { background: `rgba(${color.rgb},0.10)` } : undefined}
              >
                <div className="lp-bot-line">
                  <button
                    type="button"
                    className="lp-bot-row"
                    onClick={() => props.onOpenBot(bot.id)}
                    title={subtitle ? `${bot.name} · ${subtitle}` : bot.name}
                    aria-label={collapsed ? (subtitle ? `${bot.name}, ${subtitle}` : bot.name) : undefined}
                  >
                    <Avatar id={bot.id} name={bot.name} avatarKey={bot.avatarKey} tone={bot.tone} />
                    <span className="lp-bot-text lp-text">
                      <strong>{bot.name}</strong>
                      {subtitle ? <span>{subtitle}</span> : null}
                    </span>
                    {collapsed && bot.liveRunning && steps.length ? (
                      <span className="lp-live-count" aria-hidden="true">
                        {steps.length}
                      </span>
                    ) : null}
                  </button>
                  {!collapsed ? (
                    <button
                      type="button"
                      className="lp-bot-toggle"
                      aria-expanded={open}
                      aria-controls={stepsId}
                      aria-label={`${open ? "Hide" : "Show"} ${bot.name} steps`}
                      title={open ? "Hide steps" : "Show steps"}
                      onClick={() =>
                        setOpenBots((current) => ({ ...current, [bot.id]: !open }))
                      }
                    >
                      <LiveIcon name="chevron" size={12} />
                    </button>
                  ) : null}
                </div>
                {open ? (
                  steps.length ? (
                    <ol
                      id={stepsId}
                      className="lp-live-steps lp-text"
                      aria-label={`${bot.name} plan steps`}
                      style={{ borderLeftColor: color.hex }}
                    >
                      {steps.map((label, index) => {
                        const current = Boolean(bot.liveRunning) && index === steps.length - 1;
                        return (
                          <li
                            // biome-ignore lint/suspicious/noArrayIndexKey: steps are an ordered, append-only trail
                            key={`${index}-${label}`}
                            className={current ? "is-current" : "is-done"}
                            aria-current={current ? "step" : undefined}
                          >
                            <span
                              className="lp-step-mark"
                              aria-hidden="true"
                              style={current ? { borderColor: color.hex } : undefined}
                            />
                            <span className="lp-live-label">{label}</span>
                            {current ? <span className="lp-step-now">now</span> : null}
                          </li>
                        );
                      })}
                    </ol>
                  ) : (
                    <p id={stepsId} className="lp-steps-empty lp-text">
                      No plan running. Steps show here while {bot.name} works.
                    </p>
                  )
                ) : null}
              </div>
            );
          })}
          {props.groups.map((group) => (
            <button
              key={group.threadId}
              type="button"
              className={["lp-bot-row", group.active ? "is-active" : ""]
                .filter(Boolean)
                .join(" ")}
              onClick={() => props.onOpenGroup(group.threadId, group.botId)}
              title={group.name}
              aria-label={collapsed ? `${group.name}, ${group.meta ?? "Group"}` : undefined}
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
