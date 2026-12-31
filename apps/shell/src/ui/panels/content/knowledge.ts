// What a knowledge source is and how its state reads. No React here.

import { dateLocale } from "@/lib/i18n/translator";
import type { KbDocument, WebsiteKnowledgePreview, KnowledgeFilePreview } from "@/lib/api";
import { knowledgeContentLimitBytes } from "@/lib/knowledge-upload-limits";
import { extension } from "./files";
import { t } from "@/lib/i18n/screens/content";

export type SourceKind = "facts" | "files" | "sites";
export const sourceKind = (doc: Pick<KbDocument, "source_adapter" | "content_type">): SourceKind =>
  doc.source_adapter === "website" || doc.content_type === "url" ? "sites" : doc.content_type === "text" ? "facts" : "files";

/** Only the states a person should notice; a source that is ready says nothing. */
export function sourceState(doc: Pick<KbDocument, "status" | "source_last_error_code" | "source_state">): { text: string; tone?: "orange" | "red" } | null {
  switch (doc.status) {
    case "pending": case "processing": return { text: t("content.source.reading") };
    case "deleting": return { text: t("content.source.deleting") };
    case "reindex_required": return { text: t("content.source.refresh"), tone: "orange" };
    case "flagged": return { text: t("content.source.held"), tone: "orange" };
    case "failed": return { text: t("content.crawl.failed"), tone: "red" };
    default: return doc.source_state === "revoked" ? { text: t("content.source.disconnected"), tone: "orange" } : doc.source_last_error_code ? { text: t("content.source.checkFailed"), tone: "orange" } : null;
  }
}

const day = (value: string) => new Date(value).toLocaleDateString(dateLocale(), { day: "numeric", month: "short" });
function fileWord(type: string): string {
  if (type === "pdf") return "PDF";
  if (type === "docx") return "Word";
  return t(type === "xlsx" ? "content.source.sheet" : type === "pptx" ? "content.source.slides" : type === "image" ? "content.source.picture" : "content.way.file");
}
export function sourceLine(doc: KbDocument): string {
  const kind = sourceKind(doc);
  if (kind !== "sites") return t("content.source.added", { kind: kind === "facts" ? t("content.source.text") : fileWord(doc.content_type), date: day(doc.created_at) });
  const read = doc.source_last_success_at ? t("content.source.read", { date: day(doc.source_last_success_at) }) : t("content.source.addedOn", { date: day(doc.created_at) });
  return [t("content.way.page"), read, doc.source_refresh_schedule_enabled === 1 && t(doc.source_refresh_schedule_available === false ? "content.source.checkPaused" : doc.source_refresh_interval_hours === 168 ? "content.source.weekly" : "content.source.daily")].filter(Boolean).join(", ");
}

/** These are read by the server first; the person checks the text before it is kept. */
export const needsReading = (name: string) => ["pdf", "docx", "xlsx", "pptx", "png", "jpg", "jpeg"].includes(extension(name));
export const isPlainText = (file: { name: string; type: string }) => /^text\//.test(file.type) || file.type === "" || /\.(md|txt|csv|json|ts|tsx|js|jsx|py|html|xml|ya?ml|log)$/i.test(file.name);
export function fileFormat(name: string): "pdf" | "docx" | "xlsx" | "pptx" | "image" {
  const end = extension(name);
  return end === "docx" || end === "xlsx" || end === "pptx" ? end : ["png", "jpg", "jpeg"].includes(end) ? "image" : "pdf";
}
export const titleOf = (name: string) => name.replace(/\.[^.]+$/, "");
export const titleOfPage = (address: string) => { const url = new URL(address); return url.pathname.split("/").filter(Boolean).pop()?.replace(/[-_]+/g, " ") ?? url.hostname; };
/** One bot or project keeps more than the shared pool does. */
export const limitWords = (projectId: string | undefined) => `${knowledgeContentLimitBytes(projectId) / 1_048_576} MB`;

/** What is being added, and how the server can check that the text came from that file or page. */
export type Source = { kind: "text" } | { kind: "file"; bytes: string; preview: KnowledgeFilePreview } | { kind: "page"; connectionId: string; preview: WebsiteKnowledgePreview };
export function newDocument(source: Source, title: string, text: string, projectId: string | undefined, key: string) {
  const base = { title, idempotency_key: key, ...(projectId ? { project_id: projectId } : {}) };
  if (source.kind === "page") return { ...base, content: text, content_type: "url", source_url: source.preview.final_url, website_connection_id: source.connectionId, website_requested_url: source.preview.requested_url, website_preview_sha256: source.preview.preview_sha256, website_preview_token: source.preview.preview_token };
  if (source.kind === "file") return { ...base, content: source.bytes, content_type: fileFormat(source.preview.source_file_name), source_file_name: source.preview.source_file_name, preview_content: text, preview_token: source.preview.preview_token, preview_extraction_sha256: source.preview.extraction_sha256 };
  return { ...base, content: text, content_type: "text" };
}

/** A collection's fixed id, made from its name ("Course material" is course_material). */
export const collectionId = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 60);
export const isCollectionId = (id: string) => /^[a-z][a-z0-9_-]{2,63}$/.test(id);
export const cleanPassage = (text: string) => { const plain = text.replace(/<\/?(?:kb_content|context_chunk)[^>]*>/g, "").trim(); return plain.length > 280 ? `${plain.slice(0, 280)}…` : plain; };
