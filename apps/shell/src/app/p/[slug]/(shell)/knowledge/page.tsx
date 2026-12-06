"use client";

// Knowledge Base — the curated, searchable document store for the active business or product.
//
// Deliberately a DIFFERENT mechanism from the input bar's chat uploads (ComposerDock's Uploads
// panel): a KB entry is chunked, embedded, and searchable across every conversation in this
// space/project going forward; a chat upload is a raw file scoped to the ONE conversation that
// attached it, read directly by the agent's own filesystem tools. This page used to be reachable
// only through a since-removed "Attach a file" button buried in the input bar. Space-wide entries
// use the server's 1 MiB synchronous limit; larger entries belong to a project-scoped KB.

import * as React from "react";
import { useToast, Toast } from "@naelao/ui";
import { LiveBotAvatar, LiveChips, LivePage, LivePageHeader, liveTime } from "@/components/live/LivePage";
import "@/app/live-content.css";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  listKbDocuments,
  createKbDocument,
  previewKbPdf,
  getRestoredKbDocumentContent,
  reindexRestoredKbDocument,
  deleteKbDocument,
  searchKb,
  listProjects,
  listLearnings,
  decideLearning,
  type LearningSuggestion,
  type Project,
  type KbDocument,
  type KbSearchResult,
} from "@/lib/api";
import { knowledgeContentByteLength, SPACE_KNOWLEDGE_MAX_CONTENT_BYTES } from "@/lib/knowledge-upload-limits";
import { readKnowledgePdfFile } from "@/lib/knowledge-pdf-preview";
import { KnowledgeCsvPreview } from "@/components/KnowledgeCsvPreview";

const STATUS_LABEL: Record<KbDocument["status"], string> = {
  indexed: "Ready",
  pending: "Queued",
  processing: "Reading",
  deleting: "Deleting",
  reindex_required: "Needs reindex",
  flagged: "Flagged",
  failed: "Failed",
};

/** A learning a collaborator taught a bot, waiting for the owner's OK (LearningsReview's API). */
interface PendingLearning extends LearningSuggestion {
  project: Project;
}

type KnowledgeFilter = "all" | "facts" | "files" | "sites";
const KNOWLEDGE_FILTERS: ReadonlyArray<{ key: KnowledgeFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "facts", label: "Facts" },
  { key: "files", label: "Files" },
  { key: "sites", label: "Sites" },
];

export default function KnowledgePage() {
  const { session } = useProductAuth();
  const { activeSpaceId } = useActiveSpace();
  const { toast, show } = useToast();
  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const [docs, setDocs] = React.useState<KbDocument[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState(false);
  const [showAdd, setShowAdd] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [content, setContent] = React.useState("");
  const [csvPreviewActive, setCsvPreviewActive] = React.useState(false);
  const [xlsxPreviewActive, setXlsxPreviewActive] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [pdfPreview, setPdfPreview] = React.useState<{ base64: string; receipt: Awaited<ReturnType<typeof previewKbPdf>> } | null>(null);
  const [previewingPdf, setPreviewingPdf] = React.useState(false);
  const createIdempotencyKeyRef = React.useRef<string | null>(null);

  const [query, setQuery] = React.useState("");
  const [searching, setSearching] = React.useState(false);
  const [results, setResults] = React.useState<KbSearchResult[] | null>(null);
  const [filter, setFilter] = React.useState<KnowledgeFilter>("all");
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [learnings, setLearnings] = React.useState<PendingLearning[] | null>(null);
  const [learningBusy, setLearningBusy] = React.useState<string | null>(null);
  const [learningError, setLearningError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async (showLoading = true) => {
    if (!creds) return;
    if (showLoading) setLoading(true);
    try {
      setDocs(await listKbDocuments(activeSpaceId, creds));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      if (showLoading) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  // "Waiting for your OK": pending learnings across every bot this person may review. Bots the
  // person can't manage answer 403 and are skipped, so a plain member just sees an empty card.
  const loadLearnings = React.useCallback(async () => {
    if (!creds) return;
    try {
      const all = (await listProjects(activeSpaceId, creds)).filter((p) => p.status !== "archived");
      setProjects(all);
      const results = await Promise.allSettled(all.map((project) => listLearnings(activeSpaceId, project.id, creds)));
      const rows: PendingLearning[] = [];
      results.forEach((result, index) => {
        const project = all[index];
        if (result.status === "fulfilled" && project) for (const row of result.value) rows.push({ ...row, project });
      });
      rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
      setLearnings(rows);
    } catch {
      setLearnings([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);
  React.useEffect(() => { void loadLearnings(); }, [loadLearnings]);

  async function decide(row: PendingLearning, decision: "approve" | "reject") {
    if (!creds) return;
    setLearningBusy(row.id);
    setLearningError(null);
    try {
      await decideLearning(activeSpaceId, row.project.id, row.id, decision, creds);
      setLearnings((prev) => (prev ?? []).filter((item) => item.id !== row.id));
    } catch {
      setLearningError("That learning was already reviewed or couldn't be saved.");
      void loadLearnings();
    } finally {
      setLearningBusy(null);
    }
  }

  React.useEffect(() => {
    if (!docs.some((doc) => doc.status === "deleting")) return;
    const timer = setInterval(() => { void refresh(false); }, 5_000);
    return () => clearInterval(timer);
  }, [docs, refresh]);

  async function handleAdd() {
    if (!creds || !title.trim() || !content.trim()) return;
    const submittedContent = content.trim();
    if (knowledgeContentByteLength(submittedContent) > SPACE_KNOWLEDGE_MAX_CONTENT_BYTES) {
      show("Space-wide Knowledge content is limited to 1 MiB. Add larger documents from a project Knowledge Base, which supports up to 5 MiB.");
      return;
    }
    setSaving(true);
    try {
      const idempotencyKey = createIdempotencyKeyRef.current ?? (createIdempotencyKeyRef.current = crypto.randomUUID());
      const previewFormat = pdfPreview && /\.docx$/i.test(pdfPreview.receipt.source_file_name) ? "docx"
        : pdfPreview && /\.xlsx$/i.test(pdfPreview.receipt.source_file_name) ? "xlsx"
          : pdfPreview && /\.pptx$/i.test(pdfPreview.receipt.source_file_name) ? "pptx"
            : pdfPreview && /\.(?:png|jpe?g)$/i.test(pdfPreview.receipt.source_file_name) ? "image" : "pdf";
      const created = await createKbDocument(activeSpaceId, creds, pdfPreview ? {
        title: title.trim(), content: pdfPreview.base64, content_type: previewFormat, idempotency_key: idempotencyKey,
        ...(pdfPreview.receipt.source_file_name ? { source_file_name: pdfPreview.receipt.source_file_name } : {}),
        preview_content: submittedContent, preview_token: pdfPreview.receipt.preview_token,
        preview_extraction_sha256: pdfPreview.receipt.extraction_sha256,
      } : { title: title.trim(), content: submittedContent, content_type: "text", idempotency_key: idempotencyKey });
      if (created.status === "failed") {
        createIdempotencyKeyRef.current = null;
        show("This earlier upload attempt failed. Submit again to start a new attempt.");
        await refresh();
        return;
      }
      createIdempotencyKeyRef.current = null;
      setTitle("");
      setContent("");
      setCsvPreviewActive(false);
      setXlsxPreviewActive(false);
      setPdfPreview(null);
      setFileError(null);
      setShowAdd(false);
      show("Added — it'll show as \"indexed\" once embedding finishes.");
      await refresh();
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't add that document");
    } finally {
      setSaving(false);
    }
  }

  // Text stays a direct bounded upload. PDF uses the scoped parser preview and the original file
  // bytes remain bound to the later approval request.
  async function handleFilePick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file next time
    if (!file) return;
    createIdempotencyKeyRef.current = null;
    setPdfPreview(null);
    setCsvPreviewActive(false);
    setXlsxPreviewActive(false);
    if (/\.(pdf|docx|xlsx|pptx|png|jpe?g)$/i.test(file.name)) {
      if (!creds) return;
      setFileError(null);
      setPreviewingPdf(true);
      try {
        const base64 = await readKnowledgePdfFile(file);
        const receipt = await previewKbPdf(activeSpaceId, creds, { content: base64, source_file_name: file.name });
        setTitle((current) => current || file.name.replace(/\.(pdf|docx|xlsx|pptx|png|jpe?g)$/i, ""));
        setContent(receipt.content);
        setPdfPreview({ base64, receipt });
        setXlsxPreviewActive(/\.xlsx$/i.test(file.name));
      } catch (err) {
        setFileError(err instanceof Error ? err.message : "Could not preview that document.");
      } finally {
        setPreviewingPdf(false);
      }
      return;
    }
    const looksText = /^text\//.test(file.type) || file.type === "" || /\.(md|txt|csv|json|ts|tsx|js|jsx|py|yaml|yml|log)$/i.test(file.name);
    if (!looksText || file.size > SPACE_KNOWLEDGE_MAX_CONTENT_BYTES) {
      setFileError(`Can't read "${file.name}" — Space-wide Knowledge accepts text files up to 1 MiB.`);
      return;
    }
    setFileError(null);
    setPdfPreview(null);
    file.text().then((text) => {
      setTitle((t) => t || file.name);
      setContent(text);
      setCsvPreviewActive(/\.csv$/i.test(file.name));
      setXlsxPreviewActive(false);
    }).catch(() => setFileError(`Couldn't read "${file.name}".`));
  }

  async function handleDelete(doc: KbDocument) {
    if (!creds) return;
    setBusyId(doc.id);
    try {
      const result = await deleteKbDocument(activeSpaceId, doc.id, creds);
      await refresh();
      if (result.state === "pending") show("Deletion is still in progress. This list will update when cleanup finishes.");
    } catch (err) {
      show(err instanceof Error ? err.message : "Couldn't delete that document");
    } finally {
      setBusyId(null);
    }
  }

  async function handleReindexRestoredDocument(doc: KbDocument) {
    if (!creds || doc.status !== "reindex_required") return;
    if (!window.confirm("Rebuild search indexes for this restored document from its archived chunks? This sends the stored text through the current Knowledge indexing path and may use Workers AI, Vectorize, and optional AutoRAG resources.")) return;
    setBusyId(doc.id);
    try {
      const source = await getRestoredKbDocumentContent(activeSpaceId, doc.id, creds);
      await reindexRestoredKbDocument(activeSpaceId, doc.id, creds, { title: source.title, content: source.content });
      show("Knowledge indexes rebuilt from the restored chunks.");
      await refresh();
    } catch (err) {
      show(err instanceof Error ? err.message : "Could not reindex the restored document");
      await refresh(false);
    } finally {
      setBusyId(null);
    }
  }

  async function handleSearch() {
    if (!creds || !query.trim()) { setResults(null); return; }
    setSearching(true);
    try {
      setResults(await searchKb(activeSpaceId, creds, query.trim()));
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  }

  const docTitle = (docId: string) => docs.find((d) => d.id === docId)?.title ?? docId;

  const kindOf = (d: KbDocument): KnowledgeFilter =>
    d.source_adapter === "website" || d.content_type === "url" ? "sites" : d.content_type === "text" ? "facts" : "files";
  const shownDocs = filter === "all" ? docs : docs.filter((d) => kindOf(d) === filter);
  const KIND_LABEL: Record<KnowledgeFilter, string> = { all: "Source", facts: "Fact", files: "File", sites: "Website" };
  const projectName = (id: string | null) => (id ? projects.find((p) => p.id === id)?.name ?? "One bot" : "Whole space");
  const contentTooLarge = knowledgeContentByteLength(content.trim()) > SPACE_KNOWLEDGE_MAX_CONTENT_BYTES;

  return (
    <LivePage className="lc-page">
      <LivePageHeader
        title="Knowledge"
        sub="What your bots know, and where it came from"
        actions={
          <button type="button" className={showAdd ? "lc-pill-btn" : "lc-pill-btn lc-dark"} onClick={() => setShowAdd((v) => !v)} aria-expanded={showAdd}>
            {showAdd ? "Cancel" : <><PlusIcon />Add a source</>}
          </button>
        }
      />

      {showAdd && (
        <section className="lc-card" aria-label="Add a source">
          <div className="lc-card-head"><strong>Add a source</strong></div>
          <p className="lc-card-note">It becomes searchable across every conversation in this space, not just one.</p>
          <div className="lc-add">
            <label className="lc-sr" htmlFor="lc-kb-title">Title</label>
            <input id="lc-kb-title" type="text" placeholder="Title" value={title} onChange={(e) => { createIdempotencyKeyRef.current = null; setTitle(e.target.value); }} />
            <label className="lc-sr" htmlFor="lc-kb-content">Content</label>
            <textarea
              id="lc-kb-content"
              placeholder="Paste the content — a policy, a price list, product notes…"
              value={content}
              onChange={(e) => { createIdempotencyKeyRef.current = null; setContent(e.target.value); }}
              rows={8}
            />
            {csvPreviewActive && <KnowledgeCsvPreview content={content} />}
            {xlsxPreviewActive && <KnowledgeCsvPreview content={content} delimiter="\t" kind="XLSX worksheet" />}
            <p className="lc-muted" style={{ margin: 0 }}>
              Space-wide text limit: 1 MiB ({knowledgeContentByteLength(content.trim()).toLocaleString()} bytes entered). Project Knowledge supports up to 5 MiB.
            </p>
            {pdfPreview && <div role="status" className="lc-preview-receipt">
              <strong>{/\.docx$/i.test(pdfPreview.receipt.source_file_name) ? "DOCX" : /\.xlsx$/i.test(pdfPreview.receipt.source_file_name) ? "XLSX" : /\.pptx$/i.test(pdfPreview.receipt.source_file_name) ? "PPTX" : /\.(?:png|jpe?g)$/i.test(pdfPreview.receipt.source_file_name) ? "IMAGE OCR" : "PDF"} extraction preview · {pdfPreview.receipt.parser_version}</strong>
              <div>Source SHA-256: <code>{pdfPreview.receipt.source_sha256}</code></div>
              <div>{pdfPreview.receipt.source_bytes.toLocaleString()} source bytes · {pdfPreview.receipt.extracted_bytes.toLocaleString()} extracted bytes (1 MiB Space-wide limit)</div>
              <p>Review and edit the extracted text below before saving. This selected file is bound to the preview for 15 minutes.</p>
              <ul>{pdfPreview.receipt.extraction_warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            </div>}
            <div className="lc-add-row">
              <button type="button" className="lc-pill-btn lc-dark" onClick={() => void handleAdd()} disabled={saving || previewingPdf || !title.trim() || !content.trim() || contentTooLarge}>
                {saving ? "Adding…" : "Add"}
              </button>
              <input ref={fileInputRef} type="file" accept=".pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.txt,.md,.csv,.json,.ts,.tsx,.js,.jsx,.py,.yaml,.yml,.log,text/*" style={{ display: "none" }} onChange={(event) => void handleFilePick(event)} />
              <button type="button" className="lc-pill-btn" onClick={() => fileInputRef.current?.click()} disabled={previewingPdf}>
                {previewingPdf ? "Preparing document preview…" : "Upload text, PDF, DOCX, XLSX, PPTX, PNG or JPEG"}
              </button>
              {fileError && <span className="lp-tone-bad" style={{ fontSize: 12 }}>{fileError}</span>}
            </div>
          </div>
        </section>
      )}

      <div className="lc-kb-grid">
        <section className="lc-card lc-kb-facts" aria-label="Facts and sources">
          <div className="lc-card-head">
            <strong>Facts and sources</strong>
            <span className="lc-end"><LiveChips label="Filter sources" options={KNOWLEDGE_FILTERS} value={filter} onChange={setFilter} /></span>
          </div>
          {loading ? (
            <p className="lc-empty" role="status">Loading…</p>
          ) : failed ? (
            <div className="lc-alert">
              <span role="alert">Couldn&rsquo;t load the knowledge base.</span>
              <button type="button" className="lc-pill-btn lc-sm" onClick={() => void refresh()}>Retry</button>
            </div>
          ) : docs.length === 0 ? (
            <p className="lc-empty">
              Nothing here yet. Add a source your bots should know about — it becomes searchable
              across every conversation, not just one.
            </p>
          ) : shownDocs.length === 0 ? (
            <p className="lc-empty">Nothing in this filter yet.</p>
          ) : (
            <div>
              {shownDocs.map((d) => {
                const kind = kindOf(d);
                const busy = busyId === d.id || d.status === "deleting";
                return (
                  <div key={d.id} className="lc-fact">
                    <KindIcon kind={kind} />
                    <span className="lc-fact-text">
                      <span>{d.title}</span>
                      <span>
                        {KIND_LABEL[kind]} · {d.chunk_count} chunk{d.chunk_count === 1 ? "" : "s"} · added {new Date(d.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                        {d.status !== "indexed" ? ` · ${STATUS_LABEL[d.status]}` : ""}
                      </span>
                    </span>
                    <span className="lc-fact-end">
                      <span className="lc-chip">{projectName(d.project_id)}</span>
                      {d.status === "reindex_required" && (
                        <button type="button" className="lc-link-btn" onClick={() => void handleReindexRestoredDocument(d)} disabled={busyId === d.id}>
                          {busyId === d.id ? "Reindexing…" : "Rebuild search index"}
                        </button>
                      )}
                      <button type="button" className="lc-link-btn" aria-label={`Delete ${d.title}`} onClick={() => void handleDelete(d)} disabled={busy}>
                        {busy ? "Deleting…" : "Delete"}
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="lc-card lc-kb-ok" aria-label="Waiting for your OK">
          <strong className="lc-card-title" style={{ display: "block" }}>
            Waiting for your OK{learnings && learnings.length > 0 ? ` · ${learnings.length}` : ""}
          </strong>
          <p className="lc-card-note">Things others taught your bots in chats. Nothing joins a bot&rsquo;s team memory until you say so.</p>
          {learningError && <p className="lc-alert" role="alert">{learningError}</p>}
          {learnings === null ? (
            <p className="lc-empty" role="status">Loading…</p>
          ) : learnings.length === 0 ? (
            <p className="lc-empty">Nothing waiting. When a collaborator teaches one of your bots something, it shows up here first.</p>
          ) : (
            <div className="lc-ok-list">
              {learnings.map((row) => (
                <div key={row.id} className="lc-ok">
                  <span className="lc-ok-who">
                    <LiveBotAvatar id={row.project.id} name={row.project.name} size={22} />
                    <strong>{row.project.name}</strong>
                    <span>suggested {liveTime(row.created_at)}</span>
                  </span>
                  <span className="lc-ok-text">&ldquo;{row.entity} {row.relation} {row.attribute}&rdquo;</span>
                  <span className="lc-ok-actions">
                    <button type="button" className="lc-pill-btn lc-dark lc-sm" disabled={learningBusy === row.id} onClick={() => void decide(row, "approve")}>Keep</button>
                    <button type="button" className="lc-pill-btn lc-sm" disabled={learningBusy === row.id} onClick={() => void decide(row, "reject")}>Forget</button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="lc-card" aria-label="Ask your knowledge">
        <div className="lc-card-head">
          <strong>Ask your knowledge</strong>
          <span className="lc-muted">Answers show where each part came from</span>
        </div>
        <div className="lc-ask" style={{ marginTop: 12 }}>
          <label htmlFor="lp-kb-query" className="lc-sr">Search the knowledge base</label>
          <input
            id="lp-kb-query"
            type="text"
            placeholder="Ask anything your bots should know…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void handleSearch(); }}
          />
          <button type="button" className="lc-round-send" aria-label="Search" onClick={() => void handleSearch()} disabled={searching || !query.trim()}>
            {searching ? "…" : "↑"}
          </button>
        </div>
        {searching && <p className="lc-muted" role="status" style={{ marginTop: 12 }}>Searching…</p>}
        {results !== null && !searching && (
          <div className="lc-answer">
            {results.length === 0 ? (
              <p className="lc-muted">No matches — try different words, or the source may not have finished reading yet.</p>
            ) : (
              results.map((r) => (
                <div key={r.chunk_id} className="lc-answer-item">
                  <p>{r.content.replace(/<\/?kb_content>/g, "").slice(0, 280)}{r.content.length > 280 ? "…" : ""}</p>
                  <span className="lc-chip lc-chip-cite">{docTitle(r.doc_id)} · part {r.chunk_index + 1}</span>
                </div>
              ))
            )}
          </div>
        )}
      </section>
      <Toast toast={toast} />
    </LivePage>
  );
}

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" style={{ flex: "none" }}>
      <path d="M9 4v10M4 9h10" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
    </svg>
  );
}

function KindIcon({ kind }: { kind: KnowledgeFilter }) {
  return (
    <svg className="lc-fact-icon" viewBox="0 0 18 18" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
        {kind === "sites" ? (
          <><circle cx="9" cy="9" r="6" /><path d="M3 9h12M9 3c2 2 2 10 0 12M9 3c-2 2-2 10 0 12" /></>
        ) : kind === "files" ? (
          <><path d="M5 2.5h5l3 3v10H5z" /><path d="M10 2.5v3h3" /></>
        ) : (
          <><path d="M9 3a4 4 0 0 0-2 7.5V12h4v-1.5A4 4 0 0 0 9 3z" /><path d="M7.5 14.5h3" /></>
        )}
      </g>
    </svg>
  );
}
