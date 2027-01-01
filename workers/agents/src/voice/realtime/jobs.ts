import { mintInternalToken, readBoundedResponseJson, upgradeInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import type { OwnerVoiceTicket } from "../voice-ticket.js";
import type { JobRunner } from "./call.js";

/** A job is an ordinary background run of the Bot's text planner in the same chat. That run, and
 * only that run, writes the answer there; its approvals and billing are the normal ones. */
export function chatJobs(ticket: OwnerVoiceTicket, worker: Fetcher, secret: string): JobRunner {
  const base = `http://agents-worker/spaces/${encodeURIComponent(ticket.spaceId)}/sessions/${encodeURIComponent(ticket.sessionId)}/agent`;
  const headers = async () => ({
    "content-type": "application/json",
    "x-naelao-tenant-id": ticket.tenantId,
    "x-naelao-user-id": ticket.userId,
    "x-naelao-role": ticket.callerRole,
    "x-naelao-internal-token": await mintInternalToken(secret, ticket.tenantId),
  });
  return {
    async start(key, task, another) {
      const response = await traced(worker).fetch(await upgradeInternalRequest(new Request(`${base}/run`, {
        method: "POST",
        headers: { ...await headers(), prefer: "respond-async", "x-naelao-durable-voice": "1", "x-naelao-voice-brief": "1", ...(another ? { "x-naelao-voice-followup": "1" } : {}) },
        body: JSON.stringify({ goal: task, client_message_id: key, ...(ticket.projectId ? { project_id: ticket.projectId } : {}) }),
        signal: AbortSignal.timeout(15_000),
      }), secret));
      if (!response.ok) throw new Error(`voice_job_start_failed_${response.status}`);
      const result = await readBoundedResponseJson<{ run_id?: string }>(response, 16_384);
      if (!result.run_id || !/^[-A-Za-z0-9._:]{1,160}$/.test(result.run_id)) throw new Error("voice_job_receipt_unknown");
      return result.run_id;
    },
    async status(id) {
      const response = await traced(worker).fetch(await upgradeInternalRequest(new Request(`${base}/runs/${encodeURIComponent(id)}`, {
        headers: await headers(), signal: AbortSignal.timeout(5_000),
      }), secret));
      if (!response.ok) throw new Error(`voice_job_status_failed_${response.status}`);
      const run = await readBoundedResponseJson<{ status?: string; final_answer?: string; pending_approval?: unknown; pending_question?: unknown }>(response, 262_144);
      if (run.pending_approval || run.pending_question || run.status === "awaiting_approval") return { status: "waiting" };
      if (run.status === "completed") return { status: "done", ...(run.final_answer ? { answer: run.final_answer.trim().slice(0, 4000) } : {}) };
      if (run.status === "failed" || run.status === "cancelled") return { status: "failed" };
      return { status: "running" };
    },
  };
}
