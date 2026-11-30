import type { SpaceAnalytics } from "@/lib/api";

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Fills every section the Analytics page reads, so a partial or older server response renders
 *  zeros/empty states instead of crashing the page. */
export function normalizeSpaceAnalytics(raw: unknown): SpaceAnalytics {
  const r = obj(raw), runs = obj(r.runs), autonomy = obj(r.autonomy), reliability = obj(r.reliability);
  const credits = obj(r.credits), heartbeats = obj(r.heartbeats), structure = obj(r.structure);
  return {
    window_days: num(r.window_days) || 7,
    runs: { total: num(runs.total), completed: num(runs.completed), failed: num(runs.failed), success_rate: numOrNull(runs.success_rate), vs_prior_period: numOrNull(runs.vs_prior_period) },
    autonomy: {
      tracked_runs: num(autonomy.tracked_runs), approval_interrupted_runs: num(autonomy.approval_interrupted_runs),
      completed_with_approval: num(autonomy.completed_with_approval), completed_without_approval: num(autonomy.completed_without_approval),
      completion_without_approval_rate: numOrNull(autonomy.completion_without_approval_rate), approval_requests: num(autonomy.approval_requests),
    },
    reliability: {
      avg_completion_duration_ms: numOrNull(reliability.avg_completion_duration_ms), recovered_runs: num(reliability.recovered_runs),
      completed_runs_with_duration: num(reliability.completed_runs_with_duration), recovery_rate: numOrNull(reliability.recovery_rate),
      repeated_mutation_calls: num(reliability.repeated_mutation_calls),
    },
    credits: { used: num(credits.used), vs_prior_period: numOrNull(credits.vs_prior_period) },
    tokens_used: num(r.tokens_used),
    by_agent: arr<SpaceAnalytics["by_agent"][number]>(r.by_agent),
    daily: arr<SpaceAnalytics["daily"][number]>(r.daily),
    heartbeats: { completed_with_work: num(heartbeats.completed_with_work), failed: num(heartbeats.failed), by_trigger: arr<SpaceAnalytics["heartbeats"]["by_trigger"][number]>(heartbeats.by_trigger) },
    structure: { projects: num(structure.projects), threads: num(structure.threads) },
  };
}
