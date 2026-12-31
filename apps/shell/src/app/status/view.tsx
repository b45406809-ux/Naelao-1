import * as React from "react";
import { t } from "@/lib/i18n/screens/shell";
import type { Incident } from "../../ui/shell/IncidentBanner";

type Status = "operational" | "degraded" | "down" | "unknown";
export interface StatusData {
  generated_at: string; overall: Status; incidents: Incident[];
  components: Array<{ id: string; name: string; status: Status; uptime_pct: number | null; days: Array<{ day: string; uptime_pct: number | null }> }>;
}

const COLOR: Record<Status, string> = { operational: "var(--ring-done)", degraded: "var(--ring-run)", down: "var(--ring-fail)", unknown: "var(--grey)" };
const when = (at: string) => `${at.slice(0, 16).replace("T", " ")} UTC`;
const STATES = ["investigating", "identified", "monitoring", "resolved"] as const;
const stateWord = (state: string) => { const known = STATES.find((item) => item === state); return known ? t(`shell.page.status.state.${known}`) : state; };
const row: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" };

export function StatusView({ data, failed = false }: { data: StatusData | null; failed?: boolean }) {
  return (
    <div className="n-page">
      <main className="n-page-card" style={{ width: "min(640px, 100%)" }}>
        <h1>{t("shell.page.status.meta")}</h1>
        {!data ? <p className="n-lead" role="status">{failed ? t("shell.page.status.unavailable") : t("shell.page.status.loading")}</p> : <>
          <p className="n-lead" role="status">{t(`shell.page.status.headline.${data.overall}`)}</p>
          {data.components.map((part) => (
            <div key={part.id} style={row}>
              <b>{part.name}</b>
              <span><span className="n-grey">{part.uptime_pct === null ? "" : t("shell.page.status.uptime", { pct: String(part.uptime_pct) })}</span><span style={{ color: COLOR[part.status] }}>{t(`shell.page.status.word.${part.status}`)}</span></span>
            </div>
          ))}
          <h2 style={{ fontSize: 18 }}>{t("shell.page.status.incidents")}</h2>
          {!data.incidents.length && <p className="n-grey">{t("shell.page.status.none")}</p>}
          {data.incidents.map((incident) => (
            <section key={incident.id}>
              <div style={row}><b>{incident.title}</b><span className="n-grey">{stateWord(incident.state)}</span></div>
              {incident.updates.map((update) => <p key={update.created_at}>{update.message} <small className="n-grey">{when(update.created_at)}</small></p>)}
            </section>
          ))}
          <small className="n-grey">{t("shell.page.status.checked", { time: when(data.generated_at) })}</small>
        </>}
      </main>
    </div>
  );
}
