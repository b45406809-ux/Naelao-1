import * as React from "react";
import type { Incident } from "../../ui/shell/IncidentBanner";

type Status = "operational" | "degraded" | "down" | "unknown";
export interface StatusData {
  generated_at: string; overall: Status; incidents: Incident[];
  components: Array<{ id: string; name: string; status: Status; uptime_pct: number | null; days: Array<{ day: string; uptime_pct: number | null }> }>;
}

const WORD: Record<Status, string> = { operational: "Working", degraded: "Degraded", down: "Down", unknown: "No data" };
const HEADLINE: Record<Status, string> = { operational: "Everything is working", degraded: "Some things are not working well", down: "Something is down", unknown: "No recent checks" };
const COLOR: Record<Status, string> = { operational: "var(--ring-done)", degraded: "var(--ring-run)", down: "var(--ring-fail)", unknown: "var(--grey)" };
const when = (at: string) => `${at.slice(0, 16).replace("T", " ")} UTC`;
const row: React.CSSProperties = { display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" };

export function StatusView({ data, failed = false }: { data: StatusData | null; failed?: boolean }) {
  return (
    <div className="n-page">
      <main className="n-page-card" style={{ width: "min(640px, 100%)" }}>
        <h1>Naelao status</h1>
        {!data ? <p className="n-lead" role="status">{failed ? "Status is not available right now. Try again in a minute." : "Loading"}</p> : <>
          <p className="n-lead" role="status">{HEADLINE[data.overall]}</p>
          {data.components.map((part) => (
            <div key={part.id} style={row}>
              <b>{part.name}</b>
              <span><span className="n-grey">{part.uptime_pct === null ? "" : `${part.uptime_pct}% uptime, 30 days · `}</span><span style={{ color: COLOR[part.status] }}>{WORD[part.status]}</span></span>
            </div>
          ))}
          <h2 style={{ fontSize: 18 }}>Incidents</h2>
          {!data.incidents.length && <p className="n-grey">None in the last 14 days.</p>}
          {data.incidents.map((incident) => (
            <section key={incident.id}>
              <div style={row}><b>{incident.title}</b><span className="n-grey">{incident.state}</span></div>
              {incident.updates.map((update) => <p key={update.created_at}>{update.message} <small className="n-grey">{when(update.created_at)}</small></p>)}
            </section>
          ))}
          <small className="n-grey">Checked {when(data.generated_at)}</small>
        </>}
      </main>
    </div>
  );
}
