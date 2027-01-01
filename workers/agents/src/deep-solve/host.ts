/**
 * Spec Part 32: runs a node's turn as one ordinary worker of the root, so tools, approvals, data rules and billing
 * are the ones workers already have. The tree's levels exist only in the ledger. Each turn holds its money first and
 * gives the worker that amount as its spending limit.
 */
import { DEEP_SOLVE_MIN_ALLOTMENT_MICROS } from "@naelao/billing-core";
import { availableMicros, holdCharge, settleCharge } from "./ledger.js";
import type { SchedulerHost, Turn, TurnResult } from "./scheduler.js";
import { buildTurnPrompt, DEEP_SOLVE_SYSTEM, parseTurnReply } from "./turn.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface SqlLike { exec<T = any>(query: string, ...params: any[]): { toArray(): any[] } }

/** What a worker came back with. `costMicros` is null when the real cost is not known. */
export type WorkerReply =
  | { status: "ok"; text: string; costMicros: number | null }
  | { status: "failed"; error: string; costMicros: number | null }
  | { status: "needs_you" | "paused"; costMicros: number | null };

export interface WorkerRequest { nodeId: string; prompt: string; maxCostMicros: number; signal: AbortSignal }

export function createDeepSolveHost(input: {
  sql: SqlLike; treeId: string; runWorker(request: WorkerRequest): Promise<WorkerReply>; changed?(): void; now?(): number;
}): SchedulerHost {
  const { sql, treeId } = input;
  return {
    ...(input.changed ? { changed: () => input.changed!() } : {}),
    ...(input.now ? { now: () => input.now!() } : {}),
    async runTurn(turn: Turn): Promise<TurnResult> {
      const at = input.now?.();
      const where = { treeId, nodeId: turn.nodeId, finishing: turn.finishing, ...(at === undefined ? {} : { now: at }) };
      const free = availableMicros(sql, where);
      // A node that may ask for workers keeps half back to give them.
      const estimate = turn.mayPlan ? Math.min(free, Math.max(DEEP_SOLVE_MIN_ALLOTMENT_MICROS, Math.floor(free / 2))) : free;
      const holdId = crypto.randomUUID();
      if (estimate < DEEP_SOLVE_MIN_ALLOTMENT_MICROS || !holdCharge(sql, { ...where, holdId, estimateMicros: estimate }).ok) {
        return { kind: "out_of_budget" };
      }
      // A worker that throws leaves its hold open: what it spent is unknown, so the money stays counted.
      const reply = await input.runWorker({ nodeId: turn.nodeId, prompt: `${DEEP_SOLVE_SYSTEM}\n\n${buildTurnPrompt(turn)}`, maxCostMicros: estimate, signal: turn.signal });
      if (reply.costMicros !== null) settleCharge(sql, { treeId, holdId, actualMicros: reply.costMicros });
      if (reply.status === "ok") return parseTurnReply(reply.text);
      return reply.status === "failed" ? { kind: "failed", error: reply.error } : { kind: reply.status };
    },
  };
}
