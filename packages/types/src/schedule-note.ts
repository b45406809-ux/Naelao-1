/** The note a schedule keeps between runs, and the one chat all its runs share. */
export const SCHEDULE_NOTE_MAX = 1_000;
export const SCHEDULE_NOTE_VERSIONS = 20;

export const scheduleChatId = (jobId: string): string => `schedule-${jobId}`;

/** The job behind a scheduled run's id (`scheduled-job:<jobId>:…`), or null for any other run. */
export const scheduledRunJobId = (runId: string | null | undefined): string | null =>
  /^scheduled-job:([A-Za-z0-9_-]{1,128}):/.exec(runId ?? "")?.[1] ?? null;
