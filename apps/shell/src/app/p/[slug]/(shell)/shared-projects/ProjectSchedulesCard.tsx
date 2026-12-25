"use client";

import * as React from "react";
import type { SessionCredentials } from "@/lib/api/core";
import { actOnSharedSchedule, createSharedSchedule, listSharedSchedules, type SharedSchedule } from "@/lib/api/shared-projects";

const EVERY: Array<[number, string]> = [[60, "Every hour"], [1_440, "Every day"], [10_080, "Every week"]];
const everyLabel = (minutes: number | null) => EVERY.find(([value]) => value === minutes)?.[1] ?? (minutes ? `Every ${minutes} minutes` : "Once");

export function ProjectSchedulesCard({ spaceId, session, projectId, threadId, viewerId, bots }: {
  spaceId: string; session: SessionCredentials; projectId: string; threadId: string; viewerId: string; bots: Array<{ id: string; name: string }>;
}) {
  const [rows, setRows] = React.useState<SharedSchedule[] | null>(null);
  const [text, setText] = React.useState("");
  const [every, setEvery] = React.useState(1_440);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  const load = React.useCallback(() => listSharedSchedules(spaceId, session, projectId)
    .then((listed) => setRows(listed.data))
    .catch(() => setError("Schedules could not be loaded.")), [spaceId, projectId, session.sessionToken]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<unknown>, failed: string) => {
    setBusy(true);
    setError("");
    try { await work(); await load(); } catch { setError(failed); } finally { setBusy(false); }
  };

  return (
    <div className="lp-cv-members">
      <p className="lp-cv-note">The Project's bot gets this message from you at these times. It is charged to you like a typed one.</p>
      {rows?.length === 0 && <p className="lp-cv-note">No schedules yet.</p>}
      {rows?.map((row) => (
        <div key={row.id} className="lp-cv-member">
          <div>
            <strong>{row.text}</strong>
            <small>
              {everyLabel(row.every_minutes)}
              {row.status === "paused" ? ` · paused${row.reason && row.reason !== "paused_by_person" ? ` (${row.reason.replace(/_/g, " ")})` : ""}`
                : row.next_at ? ` · next ${new Date(row.next_at).toLocaleString()}` : ""}
            </small>
          </div>
          {row.status === "paused" && row.created_by === viewerId && bots.length > 1 && (
            <select aria-label="Resume with" disabled={busy} value={row.bot_id}
              onChange={(event) => void run(() => actOnSharedSchedule(spaceId, session, projectId, row.id, "resume", event.target.value), "That bot cannot take this on.")}>
              {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.id === row.bot_id ? bot.name : `Resume with ${bot.name}`}</option>)}
            </select>
          )}
          {row.status !== "done" && (row.status === "active" || row.created_by === viewerId) && (
            <button type="button" disabled={busy} onClick={() => void run(() => actOnSharedSchedule(spaceId, session, projectId, row.id, row.status === "active" ? "pause" : "resume"), "That could not be changed.")}>
              {row.status === "active" ? "Pause" : "Resume"}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => void run(() => actOnSharedSchedule(spaceId, session, projectId, row.id, "delete"), "That could not be removed.")}>Remove</button>
        </div>
      ))}
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        void run(async () => { await createSharedSchedule(spaceId, session, projectId, { text: text.trim(), every_minutes: every, thread_id: threadId }); setText(""); }, "The schedule could not be saved.");
      }}>
        <textarea aria-label="Message to send" placeholder="What should the bot do?" value={text} maxLength={4_000} rows={2} onChange={(event) => setText(event.target.value)} />
        <select aria-label="How often" value={every} onChange={(event) => setEvery(Number(event.target.value))}>
          {EVERY.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button type="submit" disabled={busy || !text.trim()}>Add schedule</button>
      </form>
      {error && <p className="lp-cv-note" role="alert">{error}</p>}
    </div>
  );
}
