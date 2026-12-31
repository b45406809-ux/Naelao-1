"use client";

// Says that a problem is ours, so people do not blame themselves. Silent unless the operator has an open incident.

import * as React from "react";
import { t } from "@/lib/i18n/screens/shell";

export interface Incident { id: string; title: string; severity: string; state: string; components: string[]; started_at: string; resolved_at: string | null; updates: Array<{ state: string; message: string; created_at: string }> }

export const openIncidents = (data: { incidents?: Incident[] } | null) => (data?.incidents ?? []).filter((item) => item.state !== "resolved");

/** An update to an incident brings a hidden banner back. */
const seenKey = (item: Incident) => `${item.id}:${item.updates.length}`;

export function IncidentNotice({ incident, onHide }: { incident: Incident; onHide: () => void }) {
  return (
    <div role="status" style={{ position: "fixed", zIndex: 40, top: 8, left: "50%", transform: "translateX(-50%)", width: "max-content", maxWidth: "calc(100vw - 16px)", display: "flex", gap: 10, alignItems: "center", padding: "8px 14px", borderRadius: 999, background: "var(--card)", boxShadow: "0 1px 2px rgba(var(--c-shade), .08), 0 12px 32px rgba(var(--c-shade), .14)", fontSize: 14 }}>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t(incident.severity === "maintenance" ? "shell.incident.maintenance" : "shell.incident.problem", { title: incident.title })}</span>
      <a href="/status" target="_blank" rel="noopener noreferrer" style={{ textDecoration: "underline", flex: "none" }}>{t("shell.incident.details")}</a>
      <button type="button" className="n-btn small" onClick={onHide}>{t("shell.hide")}</button>
    </div>
  );
}

export function IncidentBanner() {
  const [open, setOpen] = React.useState<Incident[]>([]);
  const [hidden, setHidden] = React.useState<string[]>([]);
  React.useEffect(() => {
    let live = true;
    const load = () => fetch("/api/naelao/v1/status")
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { if (live && data) setOpen(openIncidents(data as { incidents?: Incident[] })); })
      .catch(() => undefined);
    void load();
    const timer = window.setInterval(() => void load(), 5 * 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, []);
  const incident = open.find((item) => !hidden.includes(seenKey(item)));
  return incident ? <IncidentNotice incident={incident} onHide={() => setHidden((all) => [...all, seenKey(incident)])} /> : null;
}
