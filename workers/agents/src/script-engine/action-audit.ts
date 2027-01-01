// P30.04: one audit_log entry for each thing a Bot does that sends, pays, changes or deletes, written
// before it is tried and again with the outcome. Names only: never inputs, results or message text.
import { writeAudit } from "@naelao/security";
import { isReadSafeOperation } from "./assistant-access.js";
import { isReadOnlyAppCall } from "./app-reads.js";
import type { ScriptEngineEnv, ScriptRunResult } from "./types.js";

export type ActionOutcome = "started" | "done" | "failed" | "refused" | "waiting" | "used";
export interface ActionAuditEntry {
  /** One id for an attempt and its result. */
  attempt: string;
  action: string;
  outcome: ActionOutcome;
  /** A connected app and tool, or nothing. */
  target?: string;
}

/**
 * Everything not listed here or known to only read is logged, so a new tool is covered without anyone
 * remembering it. These stay inside the run's own workspace and plan, only look, or (`Bash`, `Naelao`,
 * `Delegate`) hand on to operations that are each checked here themselves.
 */
const INSIDE_THE_RUN = new Set(["Bash", "Edit", "Write", "Naelao", "Delegate", "Discover", "AskUser",
  "code.execute_python", "environment.status", "tunnel.status",
  ...["connections", "navigate", "observe", "scroll", "extract", "screenshot", "see", "reflex", "close"].map((name) => `browser.${name}`)]);
const INSIDE_PREFIXES = ["plan.", "lock.", "agent."];
/** Shell approval subjects: the shell command that would leave the sandbox. */
const OUTWARD_SHELL = new Set(["Bash.network", "Bash.platform_commands"]);

export function isAuditedAction(name: string): boolean {
  if (OUTWARD_SHELL.has(name)) return true;
  return !isReadSafeOperation(name) && !INSIDE_THE_RUN.has(name) && !INSIDE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Writes to the tenant's `audit_log`. Who, where and which run are read from the run at the time of writing. */
export function actionAuditWriter(db: D1Database) {
  return (entry: ActionAuditEntry, from: ScriptEngineEnv) => writeAudit(db, {
    tenantId: from.tenantId,
    eventType: "bot_action",
    actorId: from.agentId,
    actorRole: "bot",
    resourceType: "bot_action",
    resourceId: entry.attempt,
    action: entry.action,
    metadata: {
      action: entry.action,
      space_id: from.spaceId,
      project_id: from.projectId,
      run_id: from.runId,
      chat_id: from.currentSessionId,
      for_user: from.userId,
      // Outside a shared chat an entry is the person's own (P30.07).
      ...(from.userId && !from.sharedChat ? { private_to: from.userId } : {}),
      target: entry.target,
      outcome: entry.outcome,
    },
  });
}

const plain = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(value) ? value : undefined;

export function actionTarget(name: string, params: Record<string, unknown>): string | undefined {
  if (name !== "mcp.call") return undefined;
  return [plain(params.server), plain(params.tool)].filter(Boolean).join("/") || undefined;
}

const REFUSED = /^(?:role_firewall_denied|planner_capability_boundary|destructive_mutation_denied|space_limit_|action_denied|mutation_)/;

/** Runs one operation with its entries around it. If the first entry cannot be written, nothing runs. */
export async function auditedRun(env: ScriptEngineEnv, name: string, params: Record<string, unknown>,
  run: () => Promise<ScriptRunResult>): Promise<ScriptRunResult> {
  const write = env.auditAction;
  if (!write || !isAuditedAction(name)) return run();
  const target = actionTarget(name, params);
  const entry = { attempt: crypto.randomUUID(), action: name, ...(target ? { target } : {}) };
  // Reading a connected account is not a change: one line per run says the account was used.
  if (name === "mcp.call" && await isReadOnlyAppCall(env, params)) {
    const account = plain(params.server) ?? "app";
    env.auditedAccounts ??= new Set<string>();
    const seen = env.auditedAccounts;
    if (!seen.has(account)) {
      seen.add(account);
      await write({ ...entry, target: account, outcome: "used" }, env).catch(() => { seen.delete(account); });
    }
    return run();
  }
  try {
    await write({ ...entry, outcome: "started" }, env);
  } catch {
    return { ok: false, error: "audit_log_unavailable: nothing was done, because it could not be recorded. Try again.", tier: 1, duration_ms: 0, tokens_used: 0 };
  }
  const finish = (outcome: ActionOutcome) => write({ ...entry, outcome }, env).catch(() => { console.error(JSON.stringify({ event: "audit_outcome_not_written", action: name })); });
  let result: ScriptRunResult;
  try { result = await run(); }
  catch (error) { await finish("failed"); throw error; }
  await finish(result.ok ? "done" : REFUSED.test(String(result.error ?? "")) ? "refused" : "failed");
  return result;
}

/**
 * A shell request that sends something (anything but GET or HEAD) is logged by the host it goes to, never its
 * address or body. If the first entry cannot be written, nothing is sent.
 */
export function auditedShellEgress(env: ScriptEngineEnv, send: (request: Request) => Promise<Response>): (request: Request) => Promise<Response> {
  return async (request) => {
    const write = env.auditAction;
    if (!write || request.method === "GET" || request.method === "HEAD") return send(request);
    const target = plain(new URL(request.url).hostname);
    const entry = { attempt: crypto.randomUUID(), action: "Bash.network", ...(target ? { target } : {}) };
    try { await write({ ...entry, outcome: "started" }, env); }
    catch { throw new Error("audit_log_unavailable: nothing was sent, because it could not be recorded"); }
    const finish = (outcome: ActionOutcome) => write({ ...entry, outcome }, env).catch(() => { console.error(JSON.stringify({ event: "audit_outcome_not_written", action: "Bash.network" })); });
    let response: Response;
    try { response = await send(request); }
    catch (error) { await finish("failed"); throw error; }
    await finish(response.ok ? "done" : "failed");
    return response;
  };
}

/** An action the approval gate stopped, or parked for a person, is logged too. Best-effort: nothing ran. */
export async function auditGate(env: ScriptEngineEnv, name: string, params: Record<string, unknown>, verdict: "denied" | "pending"): Promise<void> {
  if (!env.auditAction || !isAuditedAction(name)) return;
  const target = actionTarget(name, params);
  await env.auditAction({ attempt: crypto.randomUUID(), action: name, ...(target ? { target } : {}), outcome: verdict === "denied" ? "refused" : "waiting" }, env)
    .catch(() => { console.error(JSON.stringify({ event: "audit_gate_not_written", action: name })); });
}

/**
 * Workflow and extension writes that are carried out directly, not through a Bot's tool list (which logs its own).
 * Undefined: this one only reads, or is logged by the tool surface.
 */
export function workflowWriteTarget(operation: string, params: Record<string, unknown>): { target?: string } | undefined {
  if (["group.post", "group.write_file"].includes(operation) || /^extension\.gadget\.(?:insert|update|delete)$/.test(operation)) {
    const target = plain(params.gadget_id);
    return target ? { target } : {};
  }
  const resource = /^extension\.resource\.(structured_data|objects|jobs)$/.exec(operation)?.[1];
  // A structured-data operation is named by the extension, so its name can't say whether it writes: log it.
  if (!resource || (resource === "objects" && params.operation === "get") || (resource === "jobs" && params.operation === "status")) return undefined;
  const target = [plain(params.requirement_id), plain(params.operation)].filter(Boolean).join("/");
  return target ? { target } : {};
}

/** As `auditedRun`, for such a write: no first entry, no write. */
export async function auditedWorkflowWrite(write: ScriptEngineEnv["auditAction"], from: ScriptEngineEnv, operation: string,
  params: Record<string, unknown>, run: () => Promise<Response>): Promise<Response> {
  const found = workflowWriteTarget(operation, params);
  if (!write || !found) return run();
  const entry = { attempt: crypto.randomUUID(), action: operation, ...found };
  try { await write({ ...entry, outcome: "started" }, from); }
  catch { return Response.json({ error_code: "audit_log_unavailable" }, { status: 503 }); }
  const finish = (outcome: ActionOutcome) => write({ ...entry, outcome }, from).catch(() => { console.error(JSON.stringify({ event: "audit_outcome_not_written", action: operation })); });
  let response: Response;
  try { response = await run(); }
  catch (error) { await finish("failed"); throw error; }
  await finish(response.ok ? "done" : response.status === 403 || response.status === 409 ? "refused" : "failed");
  return response;
}
