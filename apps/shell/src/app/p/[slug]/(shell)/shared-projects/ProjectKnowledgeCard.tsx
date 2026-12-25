"use client";

import * as React from "react";
import type { SessionCredentials } from "@/lib/api/core";
import { createKbDocument, listKbDocuments, type KbDocument } from "@/lib/api/knowledge";

export function ProjectKnowledgeCard({ spaceId, session, projectId }: { spaceId: string; session: SessionCredentials; projectId: string }) {
  const [documents, setDocuments] = React.useState<KbDocument[] | null>(null);
  const [title, setTitle] = React.useState("");
  const [content, setContent] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const load = React.useCallback(() => listKbDocuments(spaceId, session, projectId)
    .then((listed) => { setDocuments(listed); setError(""); })
    .catch(() => setError("Documents could not be loaded. Try again in a moment.")), [spaceId, projectId, session.sessionToken]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { void load(); }, [load]);
  const add = () => {
    setSaving(true);
    void createKbDocument(spaceId, session, { title: title.trim(), content, project_id: projectId, idempotency_key: crypto.randomUUID() })
      .then(() => { setTitle(""); setContent(""); return load(); })
      .catch(() => setError("That document could not be saved."))
      .finally(() => setSaving(false));
  };

  return (
    <div className="lp-cv-members">
      {documents?.length === 0 && <p className="lp-cv-note">Nothing here yet. Bots can search what you add.</p>}
      {documents?.map((document) => <p key={document.id} className="lp-cv-note">{document.title}</p>)}
      <input aria-label="Document title" placeholder="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
      <textarea aria-label="Document text" placeholder="Paste the text" rows={3} value={content} onChange={(event) => setContent(event.target.value)} />
      {error && <p className="lp-cv-note" role="alert">{error}</p>}
      <button type="button" className="btn btn-ghost" disabled={saving || !title.trim() || !content.trim()} onClick={add}>Add to knowledge</button>
    </div>
  );
}
