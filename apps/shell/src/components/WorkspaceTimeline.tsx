"use client";

import * as React from "react";
import { listWorkspaceFileHistory, type SessionCredentials } from "@/lib/api";
import { historyIsPartial, timelineRows, type WorkspaceHistoryPage } from "@/lib/workspace-timeline";

// D15-10: revision timeline for one workspace file. Read-only; restore needs the checked restore contract
// (restoreId from a prepared restore record) and is not offered here yet.
export function WorkspaceTimeline({ spaceId, projectId, path, session }: { spaceId: string; projectId: string; path: string; session: SessionCredentials }) {
  const [page, setPage] = React.useState<WorkspaceHistoryPage | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setPage(null);
    setError(null);
    listWorkspaceFileHistory(spaceId, projectId, path, session)
      .then((next) => { if (!cancelled) setPage(next); })
      .catch(() => { if (!cancelled) setError("History is unavailable for this file."); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the session token identifies the viewer; a change of token reloads the page.
  }, [spaceId, projectId, path, session.sessionToken]);

  if (error) return <p role="status">{error}</p>;
  if (!page) return <p role="status">Loading history…</p>;
  const rows = timelineRows(page);
  return (
    <section aria-label={`History of ${path}`}>
      {historyIsPartial(page) && <p role="note">Older revisions are not shown.</p>}
      {rows.length === 0 ? <p>No saved revisions for this file yet.</p> : (
        <ol>
          {rows.map((row) => (
            <li key={row.revision}>
              Revision {row.revision}{row.isHead ? " (current)" : ""} · {new Date(row.updatedAt).toLocaleString()} · {row.sizeLabel}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
