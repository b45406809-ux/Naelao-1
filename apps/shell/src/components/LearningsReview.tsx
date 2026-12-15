"use client";

// "Review learnings": what collaborators taught this bot for the whole team. Nothing reaches team
// memory until the bot's owner or a manager approves it (owners' and managers' own teaching
// applies at once). Facts a person teaches in their private chat stay personal and never show here.
import * as React from "react";
import { decideLearning, listLearnings, ApiError, type LearningSuggestion, type SessionCredentials } from "@/lib/api";

export function LearningsReview({ spaceId, projectId, session }: { spaceId: string; projectId: string; session: SessionCredentials }) {
  const [rows, setRows] = React.useState<LearningSuggestion[] | null>(null);
  const [allowed, setAllowed] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // The parent rebuilds its credentials object every render; key the fetch on the token instead.
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const load = React.useCallback(() => {
    const session = sessionRef.current;
    listLearnings(spaceId, projectId, session)
      .then((data) => { setRows(data); setAllowed(true); })
      .catch((err) => { if (err instanceof ApiError && err.status === 403) setAllowed(false); else setError("Couldn't load learnings."); });
  }, [spaceId, projectId, session.sessionToken]);
  React.useEffect(load, [load]);

  if (!allowed) return null;
  async function decide(id: string, decision: "approve" | "reject") {
    setBusy(id);
    setError(null);
    try {
      await decideLearning(spaceId, projectId, id, decision, sessionRef.current);
      setRows((prev) => (prev ?? []).filter((row) => row.id !== id));
    } catch {
      setError("That learning was already reviewed or couldn't be saved.");
      load();
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="settings-block" style={{ padding: 12, marginBottom: 16 }} data-testid="learnings-review">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 }}>
        <strong style={{ fontSize: 13 }}>Review learnings</strong>
        <span style={{ fontSize: 10.5, color: "var(--text3)" }}>Team memory suggested by collaborators</span>
      </div>
      {error && <p style={{ color: "var(--danger, #c33)", fontSize: 12 }}>{error}</p>}
      {rows === null ? <p style={{ color: "var(--text3)", fontSize: 12, margin: 0 }}>Loading…</p>
        : rows.length === 0 ? <p style={{ color: "var(--text3)", fontSize: 12, margin: 0 }}>Nothing to review.</p>
        : rows.map((row) => (
          <div key={row.id} className="workflow-item" style={{ alignItems: "center" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="workflow-name">{row.entity} {row.relation} {row.attribute}</div>
              <div className="workflow-meta">Suggested {new Date(row.created_at).toLocaleString()}</div>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy === row.id} onClick={() => void decide(row.id, "reject")}>Reject</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy === row.id} onClick={() => void decide(row.id, "approve")}>Approve</button>
          </div>
        ))}
    </section>
  );
}
