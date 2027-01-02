// A person reading, changing or bringing back the note a schedule keeps between its runs.
import { SCHEDULE_NOTE_MAX, SCHEDULE_NOTE_VERSIONS } from "@naelao/types";
import { scrubSecrets, secretValuesOf } from "@naelao/security";

type Job = { tenantId: string; spaceId: string; jobId: string };
type Version = { version: number; text: string; author: "bot" | "person"; created_at: number };

async function versions(db: D1Database, job: Job): Promise<Version[]> {
  const rows = await db.prepare("SELECT version, text, author, created_at FROM scheduled_job_notes WHERE job_id = ? AND space_id = ? AND tenant_id = ? ORDER BY version DESC LIMIT ?")
    .bind(job.jobId, job.spaceId, job.tenantId, SCHEDULE_NOTE_VERSIONS).all<Version>();
  return rows.results ?? [];
}

const shown = (rows: Version[]) => ({ version: rows[0]?.version ?? 0, text: rows[0]?.text ?? "", max: SCHEDULE_NOTE_MAX, earlier: rows.slice(1) });

/** With no input, reads. With input, saves a new version unless the note changed since `input.version`. */
export async function scheduledJobNote(db: D1Database, job: Job, input: { text?: unknown; version?: unknown } | undefined, env: object, now = Date.now()) {
  let rows = await versions(db, job);
  if (!input) return { status: 200 as const, body: shown(rows) };
  if (typeof input.text !== "string" || input.text.length > SCHEDULE_NOTE_MAX) return { status: 400 as const, body: { error_code: "note_too_long", max: SCHEDULE_NOTE_MAX } };
  const current = rows[0]?.version ?? 0;
  if (input.version !== current) return { status: 409 as const, body: { error_code: "note_changed", ...shown(rows) } };
  const saved = await db.prepare("INSERT OR IGNORE INTO scheduled_job_notes (tenant_id, space_id, job_id, version, text, author, created_at) VALUES (?, ?, ?, ?, ?, 'person', ?)")
    .bind(job.tenantId, job.spaceId, job.jobId, current + 1, scrubSecrets(input.text.trim(), secretValuesOf(env)).slice(0, SCHEDULE_NOTE_MAX), now).run();
  if (!saved.meta.changes) return { status: 409 as const, body: { error_code: "note_changed", ...shown(await versions(db, job)) } };
  await db.prepare("DELETE FROM scheduled_job_notes WHERE tenant_id = ? AND job_id = ? AND version <= ?").bind(job.tenantId, job.jobId, current + 1 - SCHEDULE_NOTE_VERSIONS).run();
  rows = await versions(db, job);
  return { status: 200 as const, body: shown(rows) };
}
