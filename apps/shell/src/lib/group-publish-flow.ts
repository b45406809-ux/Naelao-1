// D22.W8: decisions for the group file publish dialog, lifted out of Chat.tsx. The component keeps the
// dialog state and the API calls.

export function canOpenPublishDialog(input: { threadId: string | undefined; canPublish: boolean }): boolean {
  return Boolean(input.threadId) && input.canPublish;
}

/** Keeps the current selection while it is still a candidate; otherwise selects the first candidate (or nothing). */
export function pickPublishSelection(current: string, candidates: ReadonlyArray<{ path: string }>): string {
  return candidates.some((item) => item.path === current) ? current : candidates[0]?.path ?? "";
}

export function publishSuccessNotice(path: string): string {
  return `Published ${path} to this group.`;
}

export function publishFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Could not publish this file. Refresh the preview and try again.";
}

export function publishListFailureMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Could not load files for this group.";
}
