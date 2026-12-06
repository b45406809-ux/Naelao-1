"use client";

import * as React from "react";
import { LiveIcon, type LiveIconName } from "./icons";

/** Phone top bar: menu (opens the sidebar drawer), page title and search. */
export function MobileTopBar({
  title,
  menuOpen,
  onMenu,
  onSearch,
}: {
  title: string;
  menuOpen: boolean;
  onMenu: () => void;
  onSearch: () => void;
}) {
  return (
    <div className="lp-mtop">
      {/* `.shell-mobile-topbar button` is the drawer toggle that browser tests click, so it holds
          exactly one button. */}
      <div className="shell-mobile-topbar">
        <button
          type="button"
          className="lp-round-btn"
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls="sidebar"
          onClick={onMenu}
        >
          <LiveIcon name="menu" />
        </button>
        <span className="mt-logo">{title}</span>
      </div>
      <button
        type="button"
        className="lp-round-btn"
        aria-label="Search"
        onClick={onSearch}
      >
        <LiveIcon name="search" />
      </button>
    </div>
  );
}

export interface TabEntry {
  key: string;
  label: string;
  icon: LiveIconName;
  badge?: number;
}

/** Phone bottom tab bar: Home, Bots, New (centre), Approvals, Chats. */
export function MobileTabBar({
  activeKey,
  onNavigate,
  onNew,
  approvals,
}: {
  activeKey: string;
  onNavigate: (key: string) => void;
  onNew?: () => void;
  approvals: number;
}) {
  const left: TabEntry[] = [
    { key: "dashboard", label: "Home", icon: "grid" },
    { key: "bots", label: "Bots", icon: "bot" },
  ];
  const right: TabEntry[] = [
    { key: "approvals", label: "Approvals", icon: "check", badge: approvals },
    { key: "sessions", label: "Chats", icon: "chat" },
  ];
  const tab = (entry: TabEntry) => (
    <button
      key={entry.key}
      type="button"
      className={["lp-tab", activeKey === entry.key ? "is-active" : ""]
        .filter(Boolean)
        .join(" ")}
      aria-current={activeKey === entry.key ? "page" : undefined}
      onClick={() => onNavigate(entry.key)}
    >
      <LiveIcon name={entry.icon} size={22} />
      <span>{entry.label}</span>
      {entry.badge ? (
        <span className="lp-tab-badge" aria-label={`${entry.badge} waiting`}>
          {entry.badge}
        </span>
      ) : null}
    </button>
  );
  return (
    <nav className="lp-tabbar" aria-label="Quick navigation">
      {left.map(tab)}
      {onNew ? (
        <button
          type="button"
          className="lp-tab-new"
          aria-label="New session"
          onClick={onNew}
        >
          <LiveIcon name="plus" size={22} />
        </button>
      ) : null}
      {right.map(tab)}
    </nav>
  );
}

/** True below the 900 px breakpoint the drawer and tab bar use. */
export function useIsMobile(): boolean {
  const [mobile, setMobile] = React.useState(false);
  React.useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return mobile;
}
