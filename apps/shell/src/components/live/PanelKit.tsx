"use client";

// The pieces every chat tab card is built from (boards LPChatTabs / MChatTabs): short soft rows,
// secondary text in grey, pill buttons. Desktop canvas cards and the phone tabs draw the same ones.

import * as React from "react";
import "@/app/live-panels.css";

export function Panel({ title, action, children }: { title?: string | undefined; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="lp-pk">
      {(title || action) && (
        <div className="lp-pk-head">
          {title ? <h3 className="lp-pk-title">{title}</h3> : <span />}
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/** One soft row. With `onToggle` the row is a button that opens its details underneath. */
export function PanelRow({ title, meta, end, open, onToggle, children }: {
  title: React.ReactNode; meta?: React.ReactNode; end?: React.ReactNode; open?: boolean; onToggle?: () => void; children?: React.ReactNode;
}) {
  const text = (
    <span className="lp-pk-text">
      <span className="lp-pk-name">{title}</span>
      {meta ? <span className="lp-pk-meta">{meta}</span> : null}
    </span>
  );
  return (
    <div className="lp-pk-item">
      <div className="lp-pk-row">
        {onToggle ? <button type="button" className="lp-pk-open" aria-expanded={Boolean(open)} onClick={onToggle}>{text}</button> : text}
        {end}
      </div>
      {children ? <div className="lp-pk-detail">{children}</div> : null}
    </div>
  );
}

export function PanelButton({ tone, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "primary" | "danger" | undefined }) {
  return <button type="button" {...props} className={["lp-pk-btn", tone ?? "", props.className ?? ""].filter(Boolean).join(" ")} />;
}

export function PanelNote({ tone, role, children }: { tone?: "warn" | "danger" | undefined; role?: "alert" | "status"; children: React.ReactNode }) {
  return <p className={["lp-pk-note", tone ?? ""].filter(Boolean).join(" ")} role={role}>{children}</p>;
}
