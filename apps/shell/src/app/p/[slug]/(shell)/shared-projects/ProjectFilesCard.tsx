"use client";

import * as React from "react";
import type { SessionCredentials } from "@/lib/api/core";
import { listSharedFiles, readSharedFile } from "@/lib/api/shared-projects";

export function ProjectFilesCard({ spaceId, session, projectId }: { spaceId: string; session: SessionCredentials; projectId: string }) {
  const [files, setFiles] = React.useState<Array<{ path: string; size: number }> | null>(null);
  const [open, setOpen] = React.useState<{ path: string; text: string } | null>(null);
  const [error, setError] = React.useState("");
  const load = React.useCallback(() => listSharedFiles(spaceId, session, projectId)
    .then((listed) => { setFiles(listed.data); setError(""); })
    .catch(() => setError("Files could not be loaded.")), [spaceId, projectId, session.sessionToken]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { void load(); }, [load]);
  const show = (path: string) => void readSharedFile(spaceId, session, projectId, path)
    .then((file) => setOpen({ path, text: file.encoding === "base64" || file.content === undefined ? "This file cannot be shown here." : file.content }))
    .catch(() => setError("That file could not be opened."));

  return (
    <div className="lp-cv-members">
      {files?.length === 0 && <p className="lp-cv-note">No files yet.</p>}
      {files?.map((file) => (
        <button key={file.path} type="button" className="btn btn-ghost" onClick={() => show(file.path)}>{file.path}</button>
      ))}
      {open && <pre aria-label={open.path}>{open.text}</pre>}
      {error && <p className="lp-cv-note" role="alert">{error}</p>}
      <button type="button" className="btn btn-ghost" onClick={() => void load()}>Refresh</button>
    </div>
  );
}
