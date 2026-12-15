/** HTTP statuses where a run poll may fail even though the durable run is still active. */
export function isTransientRunPollFailureStatus(status: number): boolean {
  return (
    status === 0 ||
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  );
}

/** A rejected stream ticket must not terminate the fire-and-forget chat watcher. */
export async function getRunStreamUrlOrNull(
  getStreamUrl: () => Promise<string>
): Promise<string | null> {
  try {
    return await getStreamUrl();
  } catch {
    return null;
  }
}
