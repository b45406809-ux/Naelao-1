"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { withErrorRef } from "@/lib/api";
import {
  AFFECTED_PARTS, MESSAGE_MAX, OPEN_STATES, SEVERITIES, TITLE_MAX, createIncident, incidentInput, isForbidden,
  listIncidents, partNames, postIncidentUpdate, splitIncidents, type Incident, type IncidentDraft, type IncidentState, type Severity,
} from "@/lib/incidents";

const EMPTY: IncidentDraft = { title: "", message: "", severity: "minor", components: [], test: true };

// Theme tokens, not Tailwind grays: this page is read on a phone in light or dark.
const card = "rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4";
const field = "mt-1 block w-full min-h-11 rounded-lg border border-[var(--border2)] bg-[var(--input-bg)] px-3 py-2 text-base text-[var(--text)]";
const button = "btn min-h-11 justify-center";
const muted = "text-sm text-[var(--text2)]";

const when = (value: string) => new Date(value).toLocaleString();
const nameOf = (list: ReadonlyArray<{ id: string; name: string }>, id: string) => list.find((item) => item.id === id)?.name ?? id;

export default function IncidentsPage() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "forbidden">("loading");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<IncidentDraft>(EMPTY);

  const load = useCallback(async () => {
    try {
      setIncidents(await listIncidents());
      setStatus("ready");
    } catch (err) {
      if (isForbidden(err)) setStatus("forbidden");
      else { setStatus("ready"); setError(withErrorRef(err, "Could not load incidents")); }
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** True when the write succeeded. */
  async function send(write: () => Promise<void>, success: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await write();
    } catch (err) {
      if (isForbidden(err)) setStatus("forbidden");
      else setError(`${withErrorRef(err, "Could not send")}. Check the list below before trying again.`);
      await load();
      setBusy(false);
      return false;
    }
    setDone(success);
    await load();
    setBusy(false);
    return true;
  }

  async function post(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const input = incidentInput(draft);
    if (!draft.title.trim() || !draft.message.trim()) return setError("Write a title and a message.");
    if (!input.components.length) return setError("Choose at least one affected part.");
    if (!draft.test && !window.confirm(`Post this as a REAL incident?\n\n${input.title}\n\nEveryone can read it on the public status page.`)) return;
    if (await send(() => createIncident(input), "Incident posted.")) setDraft(EMPTY);
  }

  function togglePart(id: string) {
    setDraft((d) => ({ ...d, components: d.components.includes(id) ? d.components.filter((c) => c !== id) : [...d.components, id] }));
  }

  if (status === "forbidden") return <p role="alert" className="text-base text-[var(--text)]">Only the Naelao team can do this.</p>;

  const { open, recent } = splitIncidents(incidents);

  return (
    <div className="mx-auto max-w-xl space-y-6 break-words text-[var(--text)]">
      <div>
        <h1 className="text-2xl font-bold">Incidents</h1>
        <p className={muted}>Posts, tests included, show on the public status page and notify Spaces that subscribed.</p>
      </div>
      {error && <p role="alert" className="rounded-lg border border-red-500 px-3 py-2 text-sm">{error}</p>}
      {done && <p role="status" className="rounded-lg border border-green-600 px-3 py-2 text-sm">{done}</p>}

      <section aria-labelledby="open-title" className="space-y-3">
        <h2 id="open-title" className="text-lg font-semibold">Open</h2>
        {status === "loading" ? <p className={muted}>Loading…</p>
          : !open.length ? <p className={muted}>No open incidents.</p>
          : open.map((incident) => <OpenIncident key={incident.id} incident={incident} busy={busy} send={send} />)}
      </section>

      <form onSubmit={(event) => void post(event)} noValidate className={`${card} space-y-4`} aria-labelledby="new-title">
        <h2 id="new-title" className="text-lg font-semibold">New incident</h2>
        <label className="flex min-h-11 items-center gap-3 font-semibold">
          <input type="checkbox" role="switch" className="h-6 w-6" checked={draft.test} onChange={(e) => setDraft({ ...draft, test: e.target.checked })} />
          This is a test
        </label>
        <p className={muted}>{draft.test ? "“TEST: ” is added to the title and the message." : "This will be posted as a real incident."}</p>
        <label className="block text-sm font-medium">Title
          <input className={field} maxLength={TITLE_MAX} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </label>
        <label className="block text-sm font-medium">Message
          <textarea className={field} rows={4} maxLength={MESSAGE_MAX} value={draft.message} onChange={(e) => setDraft({ ...draft, message: e.target.value })} />
        </label>
        <label className="block text-sm font-medium">Severity
          <select className={field} value={draft.severity} onChange={(e) => setDraft({ ...draft, severity: e.target.value as Severity })}>
            {SEVERITIES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <fieldset>
          <legend className="text-sm font-medium">Affected parts</legend>
          <div className="grid grid-cols-2 gap-x-3">
            {AFFECTED_PARTS.map((part) => (
              <label key={part.id} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="h-5 w-5 shrink-0" checked={draft.components.includes(part.id)} onChange={() => togglePart(part.id)} />
                {part.name}
              </label>
            ))}
          </div>
        </fieldset>
        <button type="submit" disabled={busy} className={`${button} btn-primary w-full`}>{draft.test ? "Post test incident" : "Post incident"}</button>
      </form>

      <section aria-labelledby="recent-title" className="space-y-3">
        <h2 id="recent-title" className="text-lg font-semibold">Recently resolved</h2>
        {!recent.length ? <p className={muted}>None.</p> : recent.map((incident) => (
          <div key={incident.id} className={card}>
            <h3 className="font-semibold">{incident.title}</h3>
            <p className={muted}>{partNames(incident.components_json)} · resolved {when(incident.resolved_at ?? incident.started_at)}</p>
          </div>
        ))}
      </section>
    </div>
  );
}

function OpenIncident({ incident, busy, send }: {
  incident: Incident; busy: boolean; send: (write: () => Promise<void>, success: string) => Promise<boolean>;
}) {
  const [state, setState] = useState<IncidentState>(incident.state as IncidentState);
  const [message, setMessage] = useState("");

  async function update(next: IncidentState, text: string) {
    if (await send(() => postIncidentUpdate(incident, next, text), next === "resolved" ? "Incident resolved." : "Update posted.")) setMessage("");
  }

  return (
    <article className={`${card} space-y-3`}>
      <div>
        <h3 className="font-semibold">{incident.title}</h3>
        <p className={muted}>{nameOf(SEVERITIES, incident.severity)} · {nameOf(OPEN_STATES, incident.state)} · {partNames(incident.components_json)} · since {when(incident.started_at)}</p>
      </div>
      <label className="block text-sm font-medium">Update
        <textarea className={field} rows={3} maxLength={MESSAGE_MAX} value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      <label className="block text-sm font-medium">State
        <select className={field} value={state} onChange={(e) => setState(e.target.value as IncidentState)}>
          {OPEN_STATES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={busy || !message.trim()} className={`${button} btn-primary`} onClick={() => void update(state, message)}>Post update</button>
        <button type="button" disabled={busy} className={`${button} btn-secondary`} onClick={() => void update("resolved", message.trim() || "This is resolved.")}>Resolve</button>
      </div>
    </article>
  );
}
