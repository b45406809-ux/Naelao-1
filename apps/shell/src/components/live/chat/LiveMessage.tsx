"use client";

// Live plan UI chat rows (LPChat / LPGroup / MChat / MGroup boards). New presentational pieces the
// chat renders when the Live UI is on; Chat.tsx keeps every bit of state and transport logic and
// hands these the content. Styles: app/live-chat.css, class prefix `lpc-`.

import * as React from "react";
import "@/app/live-chat.css";

export interface LiveAuthor {
  name: string;
  /** Avatar colour (hex). People are ink. */
  color: string;
  /** "Research · bot", "Host bot" … shown after the name on desktop. */
  role?: string | undefined;
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function initial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

export function LiveAvatar({ author, size = 30 }: { author: LiveAuthor; size?: number }) {
  return (
    <span className="lpc-avatar" aria-hidden="true" style={{ background: author.color, width: size, height: size, fontSize: size >= 30 ? 13 : 12 }}>
      {initial(author.name)}
    </span>
  );
}

/** One message: a person (dark avatar, plain text on desktop, dark right bubble on a phone) or a
 *  bot (coloured avatar, tinted bubble). `below` holds cards that belong to this turn. */
export function LiveMessageRow({
  id,
  side,
  author,
  time,
  children,
  below,
  actions,
  tint,
  onReveal,
  revealed,
}: {
  id?: string;
  side: "person" | "bot";
  author: LiveAuthor;
  time?: string | undefined;
  children?: React.ReactNode;
  below?: React.ReactNode;
  actions?: React.ReactNode;
  /** Bot bubble tint as "r,g,b". */
  tint?: string | undefined;
  onReveal?: () => void;
  revealed?: boolean;
}) {
  const style = tint ? ({ "--lpc-tint": tint } as React.CSSProperties) : undefined;
  return (
    <div
      id={id}
      className={["lpc-row", side, revealed ? "revealed" : ""].filter(Boolean).join(" ")}
      style={style}
      onClick={onReveal}
    >
      <LiveAvatar author={author} />
      <div className="lpc-col">
        <div className="lpc-meta">
          <strong>{author.name}</strong>
          {author.role && <span className="lpc-role">{author.role}</span>}
          {time && <span className="lpc-time">{time}</span>}
        </div>
        {children !== undefined && children !== null && children !== "" && <div className="lpc-bubble">{children}</div>}
        {below}
        {actions && <div className="lpc-actions">{actions}</div>}
      </div>
    </div>
  );
}

/** "Iva is comparing · step 3 of 4" with the green working dot. */
export function LiveStatusLine({ children, tone = "working" }: { children: React.ReactNode; tone?: "working" | "waiting" | "error" }) {
  return (
    <div className={`lpc-status ${tone}`} role="status">
      <span className="lpc-dot" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

/** "Iva handed tender 1 to Mara" — a hop between bots in a group. */
export function LiveHandoff({ from, to, text, note, children }: { from: LiveAuthor; to?: LiveAuthor | undefined; text: React.ReactNode; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="lpc-handoff">
      <div className="lpc-handoff-line">
        <span className="lpc-handoff-avatars">
          <LiveAvatar author={from} size={22} />
          {to && <LiveAvatar author={to} size={22} />}
        </span>
        <span>
          <strong>{text}</strong>
          {note && <small>{note}</small>}
        </span>
      </div>
      {children}
    </div>
  );
}

/** The chat card header: "Chat" and the day, plus optional controls on the right. */
export function LiveChatHeader({ title = "Chat", aside, children }: { title?: string; aside?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="lpc-head">
      <strong>{title}</strong>
      {aside && <span className="lpc-head-aside">{aside}</span>}
      {children && <span className="lpc-head-actions">{children}</span>}
    </div>
  );
}

/** Collapsed "How it got there" disclosure for a turn's tool steps. */
export function LiveSteps({ label = "Show steps", children }: { label?: string; children: React.ReactNode }) {
  return (
    <details className="lpc-steps" data-technical-detail="execution_trace">
      <summary>{label}</summary>
      <div className="lpc-steps-body">{children}</div>
    </details>
  );
}

/** Wraps an existing inline card (connector, PR, widget…) so it sits in the Live chat look. */
export function LiveAttachment({ children }: { children: React.ReactNode }) {
  return <div className="lpc-attach">{children}</div>;
}
