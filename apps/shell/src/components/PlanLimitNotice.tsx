"use client";

// Banner shown when a settings change does not fit the Space's plan: either a preview/save was refused
// (402 plan_limit_exceeded) or a save went through with `plan_warnings` (shadow mode). Links to /plan.
import * as React from "react";
import { violationLines, type PlanLimitInfo } from "@/lib/plan-format";

export function PlanLimitNotice({
  violations,
  upgradeTo,
  planHref,
  blocked = false,
}: PlanLimitInfo & {
  /** Link target for the upgrade action, e.g. `/p/my-product/plan`. */
  planHref: string;
  /** True when the change was refused; false when it was saved with a warning. */
  blocked?: boolean;
}) {
  if (!violations.length) return null;
  const lines = violationLines({ violations, upgradeTo: upgradeTo ?? null });
  return (
    <div
      role="alert"
      className="plan-limit-notice"
      style={{ border: "1px solid var(--border2, var(--border))", background: "var(--accent-dim)", borderRadius: 10, padding: "10px 12px", margin: "8px 0", display: "flex", gap: 10, alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", fontSize: 12.5 }}
    >
      <div style={{ minWidth: 0, flex: "1 1 220px" }}>
        <div style={{ fontWeight: 500, color: "var(--text)" }}>{blocked ? "Not saved: your plan doesn't include this." : "Saved, but your plan doesn't include this."}</div>
        <ul style={{ margin: "4px 0 0", paddingLeft: 18, color: "var(--text2)", overflowWrap: "anywhere" }}>
          {lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </div>
      <a href={planHref} className="btn btn-primary btn-sm" style={{ textDecoration: "none", flex: "none" }}>Upgrade</a>
    </div>
  );
}
