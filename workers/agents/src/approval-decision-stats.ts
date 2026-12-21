/**
 * "Your decisions" on the Analytics page: how a Space's people answered the approvals their bots
 * asked for, and how long that took. Pure so it can be unit-tested against plain rows; the
 * HITLApprovalDO feeds it the rows created inside the analytics window.
 *
 * - approved / declined are a person's own answers ("answered" questions count as approved: the
 *   person gave the bot what it asked for).
 * - expired is a request nobody answered in time. It is not a decline and has no answer time.
 * - median_answer_ms is over approved + declined + answered only, from created_at to resolved_at.
 *   app_tool rows are a person's app replying, not a decision, and are left out entirely.
 */

export interface ApprovalStatRow {
  status: string;
  kind: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface ApprovalDecisionStats {
  approved: number;
  declined: number;
  expired: number;
  pending: number;
  median_answer_ms: number | null;
}

function parseTime(value: string | null): number | null {
  if (!value) return null;
  const normalized = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? upper : Math.round(((sorted[mid - 1] ?? upper) + upper) / 2);
}

export function summarizeApprovalDecisions(rows: ReadonlyArray<ApprovalStatRow>): ApprovalDecisionStats {
  const stats: ApprovalDecisionStats = { approved: 0, declined: 0, expired: 0, pending: 0, median_answer_ms: null };
  const answerTimes: number[] = [];
  for (const row of rows) {
    if (row.kind === "app_tool") continue;
    if (row.status === "approved" || row.status === "answered") stats.approved += 1;
    else if (row.status === "rejected") stats.declined += 1;
    else if (row.status === "timeout" || row.status === "expired") { stats.expired += 1; continue; }
    else { stats.pending += 1; continue; }
    const created = parseTime(row.created_at);
    const resolved = parseTime(row.resolved_at);
    if (created !== null && resolved !== null && resolved >= created) answerTimes.push(resolved - created);
  }
  stats.median_answer_ms = median(answerTimes);
  return stats;
}

/** Accepted windows, matching SpaceDO's analytics windows. */
export function approvalStatsWindowDays(value: string | null): 7 | 14 | 30 | 90 {
  if (value === "14d") return 14;
  if (value === "30d") return 30;
  if (value === "90d") return 90;
  return 7;
}
