// Per-file revision timeline for the workspace Files view (D15-10). Read-only: the history route
// `GET /v1/spaces/:s/projects/:p/workspace/history` returns the revisions where this path changed.
import { t as st } from "@/lib/i18n/screens/words";


export interface WorkspaceHistoryVersion {
  revision: number;
  updatedAt: string;
  sha256?: string;
  size?: number;
  contentType?: string;
  deleted: boolean;
}

export interface WorkspaceHistoryPage {
  branch: string;
  path: string;
  headRevision: number;
  cursor: number;
  hasMore: boolean;
  versions: WorkspaceHistoryVersion[];
  resetRequired?: boolean;
  history_truncated?: boolean;
}

export interface TimelineRow {
  revision: number;
  updatedAt: string;
  deleted: boolean;
  isHead: boolean;
  sizeLabel: string;
}

function sizeLabel(version: WorkspaceHistoryVersion): string {
  if (version.deleted) return "Deleted";
  if (typeof version.size !== "number") return st("words.file.unknownSize");
  return `${Math.max(1, Math.ceil(version.size / 1024))} KB`;
}

/** Newest first. Revisions that changed the file are listed; the head flag marks the current revision. */
export function timelineRows(page: WorkspaceHistoryPage): TimelineRow[] {
  return [...page.versions]
    .sort((a, b) => b.revision - a.revision)
    .map((version) => ({
      revision: version.revision,
      updatedAt: version.updatedAt,
      deleted: version.deleted,
      isHead: version.revision === page.headRevision,
      sizeLabel: sizeLabel(version),
    }));
}

/** True when the server could not return the full history, so the UI must say the list is partial. */
export function historyIsPartial(page: WorkspaceHistoryPage): boolean {
  return page.history_truncated === true || page.resetRequired === true || page.hasMore;
}

/** What the person is looking at now: the newest listed version's content, or null when it was deleted. */
export function currentHash(page: WorkspaceHistoryPage): string | null {
  const newest = [...page.versions].sort((a, b) => b.revision - a.revision)[0];
  return newest && !newest.deleted ? newest.sha256 ?? null : null;
}

/** A version can be restored when it had content that differs from what is there now. */
export function restorable(page: WorkspaceHistoryPage, revision: number): boolean {
  const version = page.versions.find((item) => item.revision === revision);
  return Boolean(version && !version.deleted && version.sha256 !== currentHash(page));
}

