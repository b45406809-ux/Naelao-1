// D20.M3.3 per-space sequence numbers and a bounded catch-up buffer, kept in the tenant WsHubDO's SQL
// storage so it survives hibernation. The buffer keeps the newest EVENT_LOG_MAX_EVENTS per Space and
// drops anything older than EVENT_LOG_MAX_AGE_MS. A reconnecting client whose last seq is no longer
// fully covered gets `resync_required` instead of a silent gap.
import type { BroadcastAudience } from "./audience";

export const EVENT_LOG_MAX_EVENTS = 1_000;
export const EVENT_LOG_MAX_AGE_MS = 10 * 60_000;

export interface EventLogSql {
  exec(query: string, ...bindings: unknown[]): Iterable<Record<string, unknown>>;
}

export interface LoggedEvent {
  seq: number;
  event: string;
  data: unknown;
  audience: BroadcastAudience;
}

export type ReplayResult =
  | { kind: "events"; events: LoggedEvent[] }
  | { kind: "resync_required"; latestSeq: number };

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS space_event_seq (space_id TEXT PRIMARY KEY, seq INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS space_event_log (space_id TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL, data TEXT NOT NULL, audience TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (space_id, seq))",
];

export class SpaceEventLog {
  constructor(private readonly sql: EventLogSql, private readonly now: () => number = () => Date.now()) {
    for (const statement of SCHEMA) this.sql.exec(statement);
  }

  private rows(query: string, ...bindings: unknown[]): Record<string, unknown>[] {
    return Array.from(this.sql.exec(query, ...bindings));
  }

  latestSeq(spaceId: string): number {
    const row = this.rows("SELECT seq FROM space_event_seq WHERE space_id = ?", spaceId)[0];
    return row ? Number(row.seq) : 0;
  }

  /** Assigns the next seq for the Space, stores the event and prunes the buffer. */
  append(spaceId: string, event: string, data: unknown, audience: BroadcastAudience): number {
    const seq = this.latestSeq(spaceId) + 1;
    const now = this.now();
    this.sql.exec(
      "INSERT INTO space_event_seq (space_id, seq) VALUES (?, ?) ON CONFLICT(space_id) DO UPDATE SET seq = excluded.seq",
      spaceId, seq,
    );
    this.sql.exec(
      "INSERT INTO space_event_log (space_id, seq, event, data, audience, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      spaceId, seq, event, JSON.stringify(data ?? null), JSON.stringify(audience), now,
    );
    this.prune(spaceId, seq, now);
    return seq;
  }

  private prune(spaceId: string, latestSeq: number, now: number): void {
    this.sql.exec(
      "DELETE FROM space_event_log WHERE space_id = ? AND (seq <= ? OR created_at < ?)",
      spaceId, latestSeq - EVENT_LOG_MAX_EVENTS, now - EVENT_LOG_MAX_AGE_MS,
    );
  }

  /** Events after `lastSeq`, or `resync_required` when the buffer no longer covers the gap. */
  replay(spaceId: string, lastSeq: number): ReplayResult {
    const latest = this.latestSeq(spaceId);
    if (!Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq > latest) {
      return { kind: "resync_required", latestSeq: latest };
    }
    this.prune(spaceId, latest, this.now());
    if (lastSeq === latest) return { kind: "events", events: [] };
    const oldest = this.rows("SELECT MIN(seq) AS seq FROM space_event_log WHERE space_id = ?", spaceId)[0]?.seq;
    const oldestSeq = oldest === null || oldest === undefined ? latest + 1 : Number(oldest);
    if (lastSeq + 1 < oldestSeq) return { kind: "resync_required", latestSeq: latest };
    const rows = this.rows(
      "SELECT seq, event, data, audience FROM space_event_log WHERE space_id = ? AND seq > ? ORDER BY seq ASC",
      spaceId, lastSeq,
    );
    return {
      kind: "events",
      events: rows.map((row) => ({
        seq: Number(row.seq),
        event: String(row.event),
        data: JSON.parse(String(row.data)) as unknown,
        audience: JSON.parse(String(row.audience)) as BroadcastAudience,
      })),
    };
  }
}
