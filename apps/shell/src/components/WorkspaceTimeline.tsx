"use client";

import * as React from "react";
import { listWorkspaceFileHistory, restoreWorkspaceFile, type SessionCredentials } from "@/lib/api";
import { currentHash, historyIsPartial, restorable, timelineRows, type WorkspaceHistoryPage } from "@/lib/workspace-timeline";

// D15-10: revision timeline for one workspace file. Restoring saves the old content as a new revision.
export function WorkspaceTimeline({ spaceId, projectId, path, session }: { spaceId: string; projectId: string; path: string; session: SessionCredentials }) {
  const [page, setPage] = React.useState<WorkspaceHistoryPage | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    setPage(null);
    setError(null);
    listWorkspaceFileHistory(spaceId, projectId, path, session)
      .then((next) => { if (!cancelled) setPage(next); })
      .catch(() => { if (!cancelled) setError("History is unavailable for this file."); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the session token identifies the viewer; a change of token reloads the page.
  }, [spaceId, projectId, path, session.sessionToken, version]);

  if (error) return <p role="status">{error}</p>;
  if (!page) return <p role="status">Loading history…</p>;
  const rows = timelineRows(page);
  async function restore(revision: number) {
    if (!window.confirm(`Restore ${path} to revision ${revision}? The current version stays in the history.`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await restoreWorkspaceFile(spaceId, projectId, session, { path, revision, expectedHash: currentHash(page!) });
      setNotice("Restored.");
      setVersion((value) => value + 1);
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : "Could not restore this version.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label={`History of ${path}`}>
      {historyIsPartial(page) && <p role="note">Older revisions are not shown.</p>}
      {rows.length === 0 ? <p>No saved revisions for this file yet.</p> : (
        <ol>
          {rows.map((row) => (
            <li key={row.revision}>
              Revision {row.revision}{row.isHead ? " (current)" : ""} · {new Date(row.updatedAt).toLocaleString()} · {row.sizeLabel}
              {restorable(page, row.revision) && <button type="button" disabled={busy} onClick={() => void restore(row.revision)}>Restore</button>}
            </li>
          ))}
        </ol>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
