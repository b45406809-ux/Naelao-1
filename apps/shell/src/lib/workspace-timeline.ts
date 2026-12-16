// Per-file revision timeline for the workspace Files view (D15-10). Read-only: the history route
// `GET /v1/spaces/:s/projects/:p/workspace/history` returns the revisions where this path changed.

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
  if (typeof version.size !== "number") return "Unknown size";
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
