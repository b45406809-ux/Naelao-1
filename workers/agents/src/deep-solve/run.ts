/**
 * Spec Part 32: one Deep Solve run on the root's own workers. A node's turn is one ordinary sub-agent, so tools,
 * approvals, data rules and account billing are the ones sub-agents already have; the ledger caps the run on top.
 */
import { deepSolveSize } from "@naelao/billing-core";
import { ensureDeepSolveSchema, readTree, startTree, stopTree } from "./ledger.js";
import { createDeepSolveHost, type WorkerReply, type WorkerRequest } from "./host.js";
import { runTree, type Outcome } from "./scheduler.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface SqlLike { exec<T = any>(query: string, ...params: any[]): { toArray(): any[] } }

const CREDIT_MICROS = 10_000;

export interface SubAgentSpawner {
  /** Runs one sub-agent and returns its receipt from `agent.spawn`. */
  spawn(task: { sub_agent_id: string; goal: string; budget_tokens: number }): Promise<{ results?: Array<{ ok?: boolean; output?: unknown; error?: unknown; status?: string }> }>;
  /** Tokens the sub-agent used, or null when that is not known. */
  tokensUsed(id: string): number | null;
  stop(id: string): Promise<unknown>;
  /** What one token of the run's model costs, micro-USD, input and output mixed as workers use them. */
  microsPerToken: number;
  maxWorkerTokens: number;
}

export const microsPerToken = (pricing: { inputUsdPerToken: number; outputUsdPerToken: number }): number =>
  (pricing.inputUsdPerToken * 0.9 + pricing.outputUsdPerToken * 0.1) * 1_000_000;

export function subAgentRunner(spawner: SubAgentSpawner, running = new Set<string>()): (request: WorkerRequest) => Promise<WorkerReply> {
  return async ({ prompt, maxCostMicros, signal }) => {
    const id = crypto.randomUUID();
    const budget = Math.min(spawner.maxWorkerTokens, Math.floor(maxCostMicros / spawner.microsPerToken));
    if (budget < 1) return { status: "failed", error: "budget_too_small_for_model", costMicros: 0 };
    const stop = () => { void spawner.stop(id).catch(() => undefined); };
    signal.addEventListener("abort", stop, { once: true });
    running.add(id);
    try {
      const receipt = (await spawner.spawn({ sub_agent_id: id, goal: prompt, budget_tokens: budget })).results?.[0];
      const tokens = spawner.tokensUsed(id);
      const costMicros = tokens === null ? null : Math.ceil(tokens * spawner.microsPerToken);
      // The spawn receipt marks a worker's words as data for a model to read; the report keeps only the words,
      // and the next turn wraps reports as data again (turn.ts).
      if (receipt?.ok) return { status: "ok", text: (typeof receipt.output === "string" ? receipt.output : JSON.stringify(receipt.output ?? ""))
        .replace(/^<untrusted_subagent_result>\n([\s\S]*)\n<\/untrusted_subagent_result>$/, "$1"), costMicros };
      // Waiting for an approval or an answer is the person's turn; the action has not happened.
      if (receipt?.status?.startsWith("awaiting_")) return { status: "failed", error: "needs_the_person: not done, it is waiting in your approvals", costMicros };
      return { status: "failed", error: String(receipt?.error ?? "worker_failed").slice(0, 500), costMicros };
    } finally {
      running.delete(id);
      signal.removeEventListener("abort", stop);
    }
  };
}

export type StartRefusal = "deep_solve_not_in_plan" | "deep_solve_goal_required" | "deep_solve_budget_invalid";

/** P32.01 and P32.03: only a plan that has Deep Solve, with a budget of at least one useful worker. */
export function openDeepSolve(sql: SqlLike, input: { treeId: string; plan: string; goal: string; budgetCredits: number; now?: number }): StartRefusal | null {
  const size = deepSolveSize(input.plan);
  if (!size) return "deep_solve_not_in_plan";
  const goal = input.goal.trim();
  if (!goal || goal.length > 8_000) return "deep_solve_goal_required";
  if (!Number.isSafeInteger(input.budgetCredits) || input.budgetCredits < 5 || input.budgetCredits > 100_000) return "deep_solve_budget_invalid";
  ensureDeepSolveSchema(sql);
  startTree(sql, { treeId: input.treeId, goal, budgetMicros: input.budgetCredits * CREDIT_MICROS, size, ...(input.now === undefined ? {} : { now: input.now }) });
  return null;
}

export async function runDeepSolve(sql: SqlLike, treeId: string, spawner: SubAgentSpawner, changed?: () => void): Promise<Outcome> {
  const running = new Set<string>();
  const host = createDeepSolveHost({ sql, treeId, runWorker: subAgentRunner(spawner, running), changed: () => {
    // The person pressed Stop: end the workers still going, so they stop spending.
    if (readTree(sql, treeId)?.stopped) for (const id of running) void spawner.stop(id).catch(() => undefined);
    changed?.();
  } });
  return runTree(sql, treeId, host);
}

export function stopDeepSolve(sql: SqlLike, treeId: string): boolean {
  if (!readTree(sql, treeId)) return false;
  stopTree(sql, treeId);
  return true;
}

/** What the person is told in the chat when the run ends. */
export function outcomeMessage(outcome: Outcome, usedMicros: number): string {
  const used = `Deep Solve used ${(usedMicros / CREDIT_MICROS).toFixed(1)} credits.`;
  if (outcome.status === "answered") {
    const early = outcome.stoppedEarly === "budget" ? "The budget ran out, so this is the best answer so far.\n\n"
      : outcome.stoppedEarly === "no_progress" ? "It stopped because new rounds found nothing new.\n\n" : "";
    return `${early}${outcome.answer}\n\n${used}`;
  }
  const why = { failed: "Deep Solve could not finish.", stopped: "Deep Solve was stopped.", time_limit: "Deep Solve reached its time limit.",
    paused: "Deep Solve paused because your usage window is used up.", waiting_for_you: "Deep Solve is waiting for you." }[outcome.status];
  return `${why} ${used}`;
}

