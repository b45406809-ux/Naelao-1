"use client";

// Live plan UI page primitives (LP6/LP7, docs/research/live-plan-ui-plan.md). Every core and
// workspace page renders inside <LivePage>, which carries the `lp-page` scope that also restyles
// legacy @naelao/ui classes (cards, buttons, settings rows) used by the panels inside it.

import "@/app/live-pages.css";
import * as React from "react";
import { resolveOrigamiDropKey } from "@naelao/types";
import type { Project } from "@/lib/api";
import { botColor, initialOf } from "@/lib/bot-color";
import { OrigamiDropAvatar } from "@/lib/origamiDrop";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function LivePage({
  children,
  className,
  narrow,
  ...rest
}: React.HTMLAttributes<HTMLDivElement> & { narrow?: boolean }) {
  return (
    <div className={cx("page-view lp-page", className)} {...rest}>
      <div className={cx("lp-page-inner", narrow && "lp-narrow")}>{children}</div>
    </div>
  );
}

export function LivePageHeader({
  title,
  sub,
  actions,
  children,
}: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="lp-head">
      {title != null && title !== "" ? <h1>{title}</h1> : null}
      {sub ? <span className="lp-head-sub">{sub}</span> : null}
      {actions || children ? <div className="lp-head-actions">{actions}{children}</div> : null}
    </header>
  );
}

export function LiveCard({
  title,
  sub,
  action,
  children,
  className,
  as: Tag = "section",
  ...rest
}: Omit<React.HTMLAttributes<HTMLElement>, "title"> & {
  title?: React.ReactNode;
  sub?: React.ReactNode;
  action?: React.ReactNode;
  as?: "section" | "div" | "article";
}) {
  return (
    <Tag className={cx("lp-card", className)} {...rest}>
      {title || action ? (
        <div className="lp-card-head">
          <div style={{ minWidth: 0 }}>
            {title ? <h2 className="lp-card-title">{title}</h2> : null}
            {sub ? <div className="lp-card-sub">{sub}</div> : null}
          </div>
          {action ? <div className="lp-card-actions">{action}</div> : null}
        </div>
      ) : null}
      {children}
    </Tag>
  );
}

export type LiveTone = "good" | "warn" | "bad" | "muted";

export function LiveStat({
  label,
  value,
  note,
  tone,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  note?: React.ReactNode;
  tone?: LiveTone;
}) {
  return (
    <div className="lp-card lp-stat">
      <span className="lp-label">{label}</span>
      <strong>{value}</strong>
      {note ? <span className={cx("lp-stat-note", tone && tone !== "muted" && `lp-tone-${tone}`)}>{note}</span> : null}
    </div>
  );
}

export function LivePill({ tone = "muted", children }: { tone?: LiveTone; children: React.ReactNode }) {
  return <span className={cx("lp-chip", `lp-pill-${tone}`)}>{children}</span>;
}

/** Segmented filter chips. `value` is the active key. */
export function LiveChips<K extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: ReadonlyArray<{ key: K; label: React.ReactNode }>;
  value: K;
  onChange: (key: K) => void;
  label: string;
}) {
  return (
    <div className="lp-chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          className="lp-chip"
          aria-pressed={option.key === value}
          onClick={() => onChange(option.key)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Use the source Project's saved avatar on every surface that already has that record.
 * The canonical Space bot keeps its existing mark unless it has a selected avatar.
 * Missing or inaccessible Project records must not masquerade as a different bot. */
export function LiveProjectAvatar({
  project,
  name,
  id,
  size = 28,
}: {
  project: Pick<Project, "id" | "name" | "role" | "avatar_key"> | null | undefined;
  name?: string | null;
  id?: string | null;
  size?: number;
}) {
  const avatarKey = project && (project.role === "space"
    ? project.avatar_key
    : resolveOrigamiDropKey(project.id, project.avatar_key));
  return (
    <LiveBotAvatar
      id={project?.id ?? id}
      name={name ?? project?.name}
      avatarKey={avatarKey}
      size={size}
    />
  );
}

export function LiveBotAvatar({
  id,
  name,
  avatarKey,
  size = 28,
}: {
  id: string | null | undefined;
  name: string | null | undefined;
  avatarKey?: string | null | undefined;
  size?: number;
}) {
  if (avatarKey?.startsWith("origami-drop:")) return <OrigamiDropAvatar id={id ?? name ?? "bot"} name={name ?? "Bot"} avatarKey={avatarKey} size={size} />;
  const color = botColor(id ?? name ?? "");
  return (
    <span
      className="lp-avatar"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        background: color.hex,
        fontSize: Math.max(10, Math.round(size * 0.43)),
      }}
    >
      {initialOf(name)}
    </span>
  );
}

export function LiveProgress({ value, color }: { value: number; color?: string | undefined }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <span className="lp-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${pct}%`, background: color }} />
    </span>
  );
}

export function LiveSearch({
  value,
  onChange,
  placeholder,
  label,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  label: string;
  id?: string;
}) {
  const fallback = React.useId();
  const inputId = id ?? fallback;
  return (
    <div className="lp-search">
      <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" style={{ flex: "none" }}>
        <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
          <circle cx="8" cy="8" r="4.5" />
          <path d="M11.5 11.5L15 15" />
        </g>
      </svg>
      <label htmlFor={inputId} className="lp-sr-only">
        {label}
      </label>
      <input id={inputId} type="search" value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

/** Short relative time like "08:12", "Yesterday" or "Mon". */
export function liveTime(value: string | number | Date | null | undefined, now: Date = new Date()): string {
  if (value === null || value === undefined || value === "") return "";
  const date = value instanceof Date ? value : new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return "";
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = date.getTime();
  if (t >= startOfDay) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (t >= startOfDay - 86_400_000) return "Yesterday";
  if (t >= startOfDay - 6 * 86_400_000) return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** "Today", "Yesterday" or "Earlier" bucket for grouped lists. */
export function liveDayBucket(value: string | number | Date | null | undefined, now: Date = new Date()): "Today" | "Yesterday" | "Earlier" {
  if (value === null || value === undefined || value === "") return "Earlier";
  const date = value instanceof Date ? value : new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = date.getTime();
  if (Number.isNaN(t)) return "Earlier";
  if (t >= startOfDay) return "Today";
  if (t >= startOfDay - 86_400_000) return "Yesterday";
  return "Earlier";
}
