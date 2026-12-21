// D07.P15.b: another session published to the same target between the coordinator reading its head and
// committing the merge (`workspace_head_raced`). Nothing was stored, so the merge is simply run again
// against the new head: the coordinator re-reads it and three-way merges the non-overlapping edits.
// Only that race is retried; a conflict, a fence error or any other failure is returned as it is.

export const MERGE_RACE_ERROR = "workspace_head_raced";
export const MERGE_RETRY_ATTEMPTS = 3;

export async function mergeWithRaceRetry(
  attempt: () => Promise<Response>,
  maxAttempts = MERGE_RETRY_ATTEMPTS,
): Promise<{ response: Response; attempts: number }> {
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const response = await attempt();
    if (attempts >= maxAttempts || response.status !== 409) return { response, attempts };
    const body = await response.clone().json().catch(() => null) as { error_code?: unknown } | null;
    if (body?.error_code !== MERGE_RACE_ERROR) return { response, attempts };
  }
}
