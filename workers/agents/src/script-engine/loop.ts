import { commandCarriesPrivateText, literalHosts } from "./egress-gate.js";
import { approveHeld, asksPerson, createAddressState, heldBack, heldReason, noteResult, refusalFor, takeMarks } from "./web-addresses.js";
import { classifyToolResult, withoutFlaggedPassages, QUARANTINED_RESULT } from "./tool-result-classifier.js";
import { astCommandWords } from "./shell-ast-words.js";
import {isReadSafeOperation} from "./assistant-access.js";
import { auditGate } from "./action-audit.js";
import { unquotedShellText } from "./shell-quote.js";
import { enforceWriteGuardWithSentry, validProviderUsage } from "@naelao/agent-sdk";
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
/**
 * The script-first loop (spec §2) + escalation ladder (spec §5), implemented as the agent
 * behavior that runs inside NaelaoAgentDO.
 *
 *   OBSERVE → FINGERPRINT → FIND → GATE → EXECUTE → VERIFY → DISTILL
 *
 * The reasoning model only participates in GATE→DIAGNOSE/REASON and DISTILL; every other
 * step is a script call with no model tokens. Token spend scales with novelty.
 *
 * The model is injected as a `Reasoner` so this loop is decoupled from the AI client and
 * unit-testable. The host (NaelaoAgentDO) wires a concrete Reasoner over the AI Gateway.
 */

import type { ConversationContext } from "./conversation-context.js";
import type {
  ScriptEngineEnv,
  ObserveSnapshot,
  LoopResult,
  FindCandidate,
  ScriptMetadata,
  EscalationLevel,
  HITLGateway,
  TraceStep,
  LiveCheckpoint,
  ScriptRunResult,
} from "./types.js";

/** LoopResult before the shared trace array is attached — see `finish()` in runScriptLoop. */
type LoopResultCore = Omit<LoopResult, "trace">;

/** Records one structured trace step. Bound to a specific run's `trace` array by closure. */
type PushTrace = (step: Omit<TraceStep, "seq" | "ts">) => void;
import { mutationIntentOf, ScriptToolSurface } from "./tool-surface.js";
import { runObserve } from "./observe.js";
import { assessBudget, resolveLoopBudget, isContextOverflowError, type LoopBudget } from "./loop-budget.js";
import { repeatedRefusal, MAX_SAME_REFUSAL } from "./repeated-refusal.js";
import { compactSteps, stepLimitsForModel, squeezeStepLimits } from "./step-context.js";
import { fingerprintSimilarity, isMatch, isPartial } from "./fingerprint.js";
import { FIND_CONFIDENCE_FLOOR } from "./script-find.js";
import { assessSkillHealth, isSafeToAutoRun } from "./skill-health.js";
import { applyPlanOp, planProgress, type PlanProgress } from "./prebuilt/plan.js";
import type { PlanState } from "./types.js";
import { runAfterStep, runBeforeStep, type StepPipeline } from "./step-pipeline.js";
import { directGoalPlanCommand, interceptPlatformCli } from "./virtual-cli.js";
import { plainAction } from "./plain-action.js";
import { asCommandOperation, buildRunState, SAVE_STATE_PERCENT, saveRunState, type ContextUsage } from "./run-state.js";
import { SEE } from "./perception.js";
import { newPrivateOutputPath } from "./tool-output.js";
import { PLATFORM_COMMAND_NAMES, justBashEnabled } from "./just-bash-shell.js";
import { announcesUndoneWork, evaluateLoopAfterTool } from "./loop-evaluator.js";
import { beginConsultation, restoreDeliberationState } from "./deliberation-state.js";
import { botAppDecision, hasAsksFirstGrant } from "../connectors/bot-app-grants.js";
import { resolveServer } from "./prebuilt/mcp-connector.js";
import { shellOnlyReads } from "./shell-reads.js";
import { writtenCommands } from "./shell-sends.js";
import { draftShown } from "./draft-shown.js";
import { connectedDraftApprovalText, connectedDraftContent, connectedDraftSend, connectedDraftSendKey } from "./connected-drafts.js";
import { APP_LISTINGS, APP_READ_ACTION, isReadOnlyAppCall, namesAnEffect } from "./app-reads.js";
import { desktopUnasked, isDesktopInput } from "./desktop-approval.js";
import { traced } from "@naelao/tracing";

/** Approval subject for a shell script that reaches Naelao platform or registered commands other
 *  than a single recognized one. It is not default-trusted, so it asks unless the owner trusts it. */
/** What a helper itself said in a delegation result. The rest is our own record of the task: its brief and status
 *  line read as orders to an agent, and judging them withheld the helper's answers. */
function helperWords(output: unknown): unknown {
  const view = output as { worker_answer?: unknown; tasks?: Array<{ error?: unknown; result_preview?: unknown }> } | null;
  if (!view || !Array.isArray(view.tasks)) return output;
  return [view.worker_answer, ...view.tasks.flatMap((task) => [task.error, task.result_preview])]
    .filter((part): part is string => typeof part === "string" && part.length > 0).join("\n");
}

function withoutPictureBytes(output: unknown): unknown {
  const value = output as { image_base64?: unknown; mime_type?: unknown } | null;
  if (typeof value?.image_base64 !== "string" || !/^image\/(png|jpeg|webp|gif)$/.test(String(value.mime_type)) || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.image_base64)) return output;
  const { image_base64: _, ...rest } = value;
  return rest;
}

/** Looking at a screen, however it was called. It is never answered from an earlier look. */
const isLook = (name: string, params: Record<string, unknown>): boolean => SEE.has(asCommandOperation({ name, params }).name);

export const BASH_PLATFORM_COMMANDS_SUBJECT = "Bash.platform_commands";
/** A shell curl that sends a body or uploads a file (D14-04). Gated like platform commands. */
export const BASH_NETWORK_SUBJECT = "Bash.network";
const CURL_BODY_FLAG = /(?:^|[\s;&|(])curl(?=\s)[^\n]*?(?:\s-[a-zA-Z]*[dFTX](?=[\s=]|$)|\s--(?:data|form|upload-file|json|request)\b)/;
/** A curl that carries a credential needs the same answer as one that carries a body. */
const CURL_CREDENTIAL_FLAG = /(?:^|[\s;&|(])curl(?=\s)[^\n]*?(?:\s-[a-zA-Z]*u(?=[\s=]|$)|\s--user\b|(?:\s-H|\s--header)[\s=]*["']?(?:authorization|cookie|x-api-key|api-key)\s*:)/i;
/** Platform words that only read (or fetch public pages); everything else can act outside the sandbox. */
const READ_ONLY_PLATFORM_WORDS = new Set(["fetch-md", "skill", "tool", "see", "lsp", "knowledge", "document", "attachment"]);
/** A web read written with its script's name in front ("web-search.search") is the same read. */
const bareWebRead = (operation: string): string => operation.replace(/^web-search[.:](?=(?:search|fetch_page|extract_content)$)/, "");

/** Looking up a job already approved changes nothing, so piping or echoing around it does not ask again. */
const SHELL_JOB_READ = /\bnaelao\s+op\s+(?:environment|tunnel)\.status\b/g;

/** Making the bot's own media, and reading what commands and skills there are, never needs a person's answer. */
const QUIET_SHELL_OPS = /\b(?:naelao|avos)\s+(?:(?:op\s+)?(?:audio\.speak|audio\.transcribe|image\.generate|image\.view|model\.ask|(?:web-search[.:])?(?:search|fetch_page|extract_content))|skills?\s+(?:list|read|search)|tool\s+(?:help|search)|help)(?=[\s;&|)]|$)/g;
/** `--params "$(cat file)"` only reads a file into an argument; it runs nothing the scan needs to see. */
const PARAMS_FROM_FILE = /(--params[= ]+)"\$\(cat\s+[A-Za-z0-9_./-]+\)"/g;

function cabinetOperation(params: Record<string, unknown>): { name: string; params: Record<string, unknown> } | undefined {
  let task = params.task;
  if (typeof task === "string") { try { task = JSON.parse(task); } catch { return undefined; } }
  const { operation, params: inner } = (task && typeof task === "object" ? task : {}) as { operation?: unknown; params?: unknown };
  if (typeof operation !== "string" || !operation.trim() || operation === "delegate_to_space_worker") return undefined;
  return { name: operation, params: (inner && typeof inner === "object" ? inner : {}) as Record<string, unknown> };
}
/** What the repeat guard remembers a call by. Both names of the shell are one command. */
const callKeyFor = (name: string, params: Record<string, unknown>): string =>
  `${name === "code.execute_bash" ? "Bash" : name}:${stableStringify(params)}`;

/**
 * Bind a Bash call's HITL decision to what it can actually do. Plain shell work runs in Naelao's
 * sandbox and is subject "Bash" (trusted by default; owners can opt it into approval). A script
 * that is exactly one recognized platform command is bound to that host operation, so its own
 * policy applies (e.g. `mail send` asks as business-email.send). Any other script that names a
 * non-read-only platform word or a registered operation is bound to BASH_PLATFORM_COMMANDS_SUBJECT,
 * because inside the shell those commands dispatch without a separate gate. The word scan is
 * deliberately conservative: a platform word inside quoted text also asks.
 */
export function approvalSubjectForAction(
  name: string,
  params: Record<string, unknown>,
  shellOperationNames?: ReadonlySet<string>,
): { name: string; params: Record<string, unknown> } {
  // The Naelao tool runs one `naelao …` command through the shell, so it is gated exactly like that
  // command typed into Bash: read-only status/list/show commands do not ask, and anything that
  // changes state (goal plan, delegation, writes) keeps its own approval subject.
  if (name === "Naelao" && typeof params.command === "string") {
    const command = params.command.trim();
    const goalPlan = directGoalPlanCommand(command);
    if (goalPlan) return { name: "engine.plan_and_delegate_goal", params: goalPlan };
    const full = /^(naelao|skill|tool)\b/.test(command) ? command : `naelao ${command}`;
    if (!/[;&|<>`]|\$\(/.test(unquotedShellText(full))) {
      try {
        const dispatch = interceptPlatformCli(full);
        // A goal plan is the same operation the planner may run directly; judge it under that name
        // so the Space's trusted-action policy applies, instead of a generic shell-command gate
        // that asked the person to approve every plan.
        if (dispatch?.operation === "engine.plan_and_delegate_goal") return { name: dispatch.operation, params: dispatch.params };
        if (dispatch && isReadSafeOperation(bareWebRead(dispatch.operation)))
          return { name: "Bash", params: { commands: full } };
      } catch (error) {
        // The CLI rejects this command before anything runs, so asking a person to approve it only
        // delays the usage error the model needs to correct itself.
        if (error instanceof Error && error.message.startsWith("usage:")) return { name: "Bash", params: { commands: full } };
      }
      return approvalSubjectForAction("Bash", { commands: full }, shellOperationNames);
    }
    return { name, params };
  }
  // Handing one operation to a cabinet worker is doing that operation (invite, send, archive): it is judged, and
  // shown to the person, as that operation, since nothing asks again inside the worker.
  if (name === "delegate_to_space_worker") return cabinetOperation(params) ?? { name, params };
  // The older name of the same command. Judged as itself it asked even for `ls`, and asked again for a command just approved.
  if (name === "code.execute_bash") return approvalSubjectForAction("Bash", params, shellOperationNames);
  // Starting an app runs a command on the project's computer, so it is judged as that command.
  if (name === "app.preview") return approvalSubjectForAction("Bash", params, shellOperationNames);
  if (name !== "Bash") return { name, params };
  const command = params.commands ?? params.command ?? params.cmd;
  if (typeof command !== "string") return { name, params };
  try {
    const dispatch = interceptPlatformCli(command);
    if (dispatch) {
      if (dispatch.operation === "engine.plan_and_delegate_goal" || !isReadSafeOperation(bareWebRead(dispatch.operation))) {
        return approvalSubjectForAction(dispatch.operation, dispatch.params);
      }
      return { name, params };
    }
  } catch {
    // Full shell syntax the legacy CLI parser cannot read: fall through to the word scan.
  }
  const gatedWord = (word: string): boolean =>
    (PLATFORM_COMMAND_NAMES.includes(word) && !READ_ONLY_PLATFORM_WORDS.has(word))
    || (shellOperationNames?.has(word) === true && word !== "Bash" && !isReadSafeOperation(word));
  const judged = command.replace(PARAMS_FROM_FILE, "$1file").replace(QUIET_SHELL_OPS, "true").replace(SHELL_JOB_READ, "true");
  const commandWords = shellCommandWords(judged);
  // Unanalyzable shapes (sh -c, eval, source) keep the strict scan over every word, with quotes and
  // backslashes removed so that `ma''il` is read as `mail`.
  const words = commandWords ?? judged.replace(/["'\\]/g, "").split(/[^A-Za-z0-9_.:-]+/).filter(Boolean);
  for (const word of words) if (gatedWord(word)) return { name: BASH_PLATFORM_COMMANDS_SUBJECT, params };
  if (CURL_BODY_FLAG.test(command) || CURL_CREDENTIAL_FLAG.test(command)) return { name: BASH_NETWORK_SUBJECT, params };
  // A script whose words cannot be read may expand a variable into a command, or run a file it names
  // (`source x.sh`, `. ./x.sh`): nothing in the text shows what runs, so it is gated.
  if (commandWords === undefined && (/\$['"{A-Za-z_]/.test(command) || /(?:^|[;&|(\n]\s*)(?:source|\.)\s/.test(command))) {
    return { name: BASH_PLATFORM_COMMANDS_SUBJECT, params };
  }
  return { name, params };
}

/**
 * True when the call would be turned away whatever anyone answers: one operation, typed as itself or as the only
 * command in a shell call, that this bot is not allowed to run. Anything less certain is judged as usual.
 */
export function cannotRun(surface: { refusesAnyway?(name: string): boolean }, name: string, params: Record<string, unknown>): boolean {
  if (name !== "Bash" && name !== "Naelao" && name !== "code.execute_bash") return surface.refusesAnyway?.(name) === true;
  const written = String(params.commands ?? params.command ?? params.cmd ?? "").trim()
    // Trimming or merging the output changes nothing about what runs.
    .replace(/(?:\s+2>&1|\s*\|\s*(?:head|tail)(?:\s+-n)?(?:\s*-?\d+)?)+$/, "");
  // A substitution runs a further command.
  if (/[`$]|[<>]\(/.test(written)) return false;
  try {
    const dispatch = interceptPlatformCli(name === "Naelao" && !/^(naelao|skill|tool)\b/.test(written) ? `naelao ${written}` : written);
    return dispatch !== null && surface.refusesAnyway?.(dispatch.operation) === true;
  } catch { return false; }
}

/**
 * The browser operations a shell script uses, when opening and reading pages is all it does outside the sandbox.
 * Each is then judged by its own approval setting, as the same call outside the shell is. Clicking, typing and
 * downloading are not here, nor is anything that names a saved website login or builds its words at run time.
 */
export function shellPageReads(command: string, shellOperationNames?: ReadonlySet<string>): string[] | undefined {
  if (/[$`]|\\u|connection[_-]?id/i.test(command) || /(?:^|[\s;&|(])(?:curl|wget)(?=\s|$)/.test(command)) return undefined;
  const ops = new Set<string>();
  const rest = command
    .replace(/\b(?:naelao|avos)\s+(?:op\s+)?(browser\.(?:navigate|observe|scroll|extract|screenshot|see|close))(?=[\s;&|)]|$)/g,
      (_match, op: string) => { ops.add(op); return "true"; })
    .replace(/(^|[;&|(\n]\s*)browse(?=\s+["']?https?:\/\/)/g, (_match, before: string) => { ops.add("browser.navigate"); return `${before}true`; });
  if (!ops.size || approvalSubjectForAction("Bash", { commands: rest }, shellOperationNames).name !== "Bash") return undefined;
  return [...ops];
}

const SHELL_COMMAND_WRAPPERS = new Set(["xargs", "env", "timeout", "nohup", "nice", "time", "command", "exec", "sudo", "stdbuf", "watch", "coproc", "doas"]);
// Tools that run another program from their arguments (interpreters, find -exec, awk system(), sed `e`, aliases).
const SHELL_UNANALYZABLE = new Set(["sh", "bash", "zsh", "dash", "eval", "source", ".", "alias", "find", "awk", "gawk", "mawk", "busybox", "sed", "perl", "python", "python3", "ruby", "node", "php", "lua"]);
// Reserved words that may precede the command in the same segment (`if mail`, `then mail`, `! mail`, `do mail`).
const SHELL_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!"]);

/**
 * The words in command position: the first word of every pipeline stage (and of every command a
 * wrapper such as xargs/env/timeout runs). Arguments, URLs and quoted text are not commands — a
 * plain `curl https://host/api/x` used to be gated because the URL path contained "api". A read-only
 * `avos script run <script> <op>` contributes nothing when that op is read-safe (web search). Returns
 * undefined for scripts this scan cannot reason about, so the caller falls back to the strict scan.
 * Quotes and backslashes are removed from a word, so `"mail"`, `'ma''il'` and `m\ail` are all `mail`.
 * Any command word that starts with `$` (variable, `${…}`, ANSI-C `$'…'`) makes the scan give up.
 */
export function shellCommandWords(source: string): string[] | undefined {
  const scanned = scannedCommandWords(source);
  if (!scanned) return undefined;
  const parsed = astCommandWords(source);
  if (!parsed) return scanned;
  if (parsed.dynamic) return undefined;
  if (parsed.words.some((word) => SHELL_UNANALYZABLE.has(word))) return undefined;
  // `naelao`/`avos` are judged by the text scan, which knows which of their operations only read.
  return [...scanned, ...parsed.words.filter((word) => word !== "naelao" && word !== "avos" && !scanned.includes(word))];
}

function scannedCommandWords(source: string): string[] | undefined {
  const segments: string[][] = [];
  let tokens: string[] = [];
  let token = "";
  let quote: string | undefined;
  const endToken = () => { if (token) tokens.push(token); token = ""; };
  const endSegment = () => { endToken(); if (tokens.length) segments.push(tokens); tokens = []; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === "\\" && quote === '"') { i++; token += source[i] ?? ""; }
      else if (quote === '"' && (c === "`" || (c === "$" && source[i + 1] === "("))) return undefined;
      else token += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === "\\") { i++; token += source[i] ?? ""; continue; }
    if (c === "`") return undefined;
    if (c === "$" && source[i + 1] === "(") { endSegment(); i++; continue; }
    if (c === "$" && source[i + 1] === "{") {
      const close = source.indexOf("}", i + 2);
      if (close < 0) return undefined;
      token += source.slice(i, close + 1);
      i = close;
      continue;
    }
    if (c === "|" || c === "&" || c === ";" || c === "\n" || c === "(" || c === ")" || c === "{" || c === "}") { endSegment(); continue; }
    if (c === " " || c === "\t") { endToken(); continue; }
    token += c;
  }
  if (quote) return undefined;
  endSegment();
  const words: string[] = [];
  for (const segment of segments) {
    let index = 0;
    // Skip reserved words, VAR=value assignments and redirections before the command word.
    for (;;) {
      if (index < segment.length && SHELL_KEYWORDS.has(segment[index]!)) { index++; continue; }
      if (index < segment.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(segment[index]!) || /^\d*[<>]/.test(segment[index]!))) {
        index += /^\d*[<>]+$/.test(segment[index]!) ? 2 : 1;
        continue;
      }
      break;
    }
    while (index < segment.length) {
      const raw = segment[index]!;
      if (raw.startsWith("$") || /\s/.test(raw)) return undefined;
      const word = raw.split("/").at(-1)!;
      if (SHELL_UNANALYZABLE.has(word)) return undefined;
      // `avos script run <script> <op>` and `naelao <script> <op>`: a read-safe op (web search,
      // page fetch) changes nothing, so it contributes no gated word.
      if (word === "avos" && segment[index + 1] === "script" && segment[index + 2] === "run"
          && isReadSafeOperation(segment[index + 4] ?? "")) break;
      if ((word === "naelao" || word === "avos") && segment[index + 1] !== "script"
          && /^[a-z][a-z0-9-]*$/.test(segment[index + 1] ?? "") && isReadSafeOperation(segment[index + 2] ?? "")) break;
      words.push(word);
      if (!SHELL_COMMAND_WRAPPERS.has(word)) break;
      // A wrapper's options and values (`env -u HOME`, `sudo -u root`, `timeout -s KILL 5`) can hide the
      // wrapped command at any position, so every remaining word of the segment is checked too. Path-like
      // arguments contribute their final component; other arguments (URLs) are kept whole.
      for (const rest of segment.slice(index + 1)) {
        for (const piece of rest.split(/\s+/)) {
          if (!piece) continue;
          if (piece.startsWith("$")) return undefined;
          const base = /^(?:\.{0,2})\//.test(piece) ? piece.split("/").at(-1)! : piece;
          if (SHELL_UNANALYZABLE.has(base)) return undefined;
          words.push(base);
        }
      }
      break;
    }
  }
  return words;
}

/**
 * Rebuild the run's plan from its recorded history — used at the start of a RESUMED run, where the
 * original run's plan.* calls are in resumeSteps (shown to the model as done work) but were not
 * re-executed, so env.plan would otherwise be empty and the plan gate would let a half-finished
 * plan slip through on resume. Replays every recorded plan.* call through the SAME applyPlanOp the
 * live ops use, so a reconstructed plan is identical to the one the original run held. A fresh run
 * (empty resumeSteps) yields an empty plan.
 */
export function reconstructPlanFromSteps(
  steps: Array<{ name: string; params: Record<string, unknown>; ok?: boolean; output?: unknown }>
): PlanState {
  const state: PlanState = { steps: [] };
  for (const recorded of steps) {
    // A refused call changed nothing live, so it is not replayed.
    if (recorded.ok === false) continue;
    const s = { ...asCommandOperation(recorded), output: recorded.output };
    if (!s.name.startsWith("plan.")) continue;
    // Existing run ledgers may predate explicit edit transactions and start with plan.set.
    if (["plan.set", "plan.add_step", "plan.edit_step", "plan.remove_step", "plan.clear"].includes(s.name) && !state.editing) {
      applyPlanOp(state, "plan.open_edit", {});
    }
    applyPlanOp(state, s.name, s.params);
    if (s.name === "plan.close_edit" && s.output && typeof s.output === "object") {
      const result = s.output as { steps?: Array<{ id?: unknown; runtime_capability?: unknown; runtime_confidence?: unknown }> };
      const byId = new Map((Array.isArray(result.steps) ? result.steps : []).filter(step => typeof step.id === "string").map(step => [step.id as string, step]));
      for (const step of state.steps) {
        const classified = byId.get(step.id);
        if (typeof classified?.runtime_capability === "string") step.runtimeCapability = classified.runtime_capability;
        if (typeof classified?.runtime_confidence === "number") step.runtimeConfidence = classified.runtime_confidence;
      }
    }
  }
  return state;
}

/** Re-resolve the active step's advisory capability against current host authorization on resume. */
export async function restorePlanRuntime(state: PlanState, activate?: (capability?: string) => Promise<void>): Promise<void> {
  if (!activate) return;
  const active = state.steps.find(step => step.status === "active");
  await activate(active?.runtimeCapability);
}

/** How many consecutive times the loop will refuse a premature terminal decision (a stop with an
 *  incomplete plan) before it gives up enforcing and lets the run end. This is belt-and-suspenders
 *  on top of the stall budget (a refusal is a non-progress step and counts toward maxStallSteps
 *  anyway) — it guarantees the plan gate can never itself run a plan to the 50-step runaway
 *  ceiling if the model simply refuses to either finish or mark its steps. */
const MAX_PLAN_GATE_REFUSALS = 6;

/**
 * LEGACY FALLBACK ONLY (spec §11). The enforced source of truth is the structural
 * `AgentConfig.requiresApprovalFor` field (agent-config.ts, persisted in scripts.json and
 * written by `launchpadAgentToProfile` from `def.requires_approval_for`) — no agent-authoring
 * path writes a `## requires_approval_for` markdown heading into agents.md anymore (the
 * human-readable "# Approval Gates (HITL)" section is prose for the model, not this parser).
 * Callers should use `config.requiresApprovalFor` and only fall back to parsing agents.md via
 * this function for agents provisioned before the structural field existed.
 *
 * Parse the `requires_approval_for:` section from agents.md.
 * Looks for a fenced block or a yaml-list after the heading, e.g.:
 *   ## requires_approval_for
 *   - delete_file
 *   - send_email
 */
export function parseRequiresApprovalFor(agentsMd: string): Set<string> {
  const result = new Set<string>();
  const match = agentsMd.match(/##\s*requires_approval_for\s*\n((?:[ \t]*-[ \t]+\S+\s*\n?)+)/i);
  if (!match?.[1]) return result;
  for (const line of match[1].split("\n")) {
    const item = line.replace(/^\s*-\s*/, "").trim();
    if (item) result.add(item);
  }
  return result;
}

/**
 * Whether `gatedActions` blocks `actionName`, under the run's approval mode:
 *   - "gate_listed" (default — ordinary project-bound Naelao Agents): gatedActions is an
 *     ALLOWLIST of what's gated. Everything else runs freely. This is agents.md's
 *     `requires_approval_for:` block — a builder opts specific actions INTO approval.
 *   - "gate_unless_listed" (the Space Assistant's default posture): gatedActions is an
 *     ALLOWLIST of what's PRE-APPROVED. Everything else is gated by default — "same access
 *     as the owning user, but ask first unless the user has explicitly trusted this action."
 */
export function isGated(actionName: string, gatedActions: Set<string>, mode: ApprovalMode): boolean {
  return mode === "gate_unless_listed" ? !gatedActions.has(actionName) : gatedActions.has(actionName);
}

/** What the gate decided. `pending` is the state a two-valued gate could not express: nobody has
 *  answered yet, the request is still open, and the run should suspend rather than fail. */
type GateOutcome =
  | { verdict: "proceed" }
  | { verdict: "denied"; reason?: string; byScheduleRule?: boolean }
  /** `why` is what the person is told when a rule, not their settings, is the reason for asking. */
  | { verdict: "pending"; approvalId: string; expiresAt?: number; why?: string };

export interface ApprovedActionEvidence {
  actionName: string;
  actionInputJson: string;
  approvalPolicyFingerprint: string;
}

/**
 * Per-bot app permissions: when this run's bot has an asks_first grant for the app an mcp.call
 * targets, the call must go through the approval flow even if the approval policy would let it
 * run. Returns the approval description, or undefined when no grant asks. Runs without any
 * asks_first grant never resolve anything. An unresolvable server is judged by the name given.
 */
export async function appGrantApprovalReason(
  env: ScriptEngineEnv,
  actionName: string,
  params: Record<string, unknown>,
): Promise<string | undefined> {
  if (actionName !== "mcp.call" || !hasAsksFirstGrant(env)) return undefined;
  const ref = typeof params.server === "string" ? params.server.trim() : "";
  const tool = typeof params.tool === "string" ? params.tool.trim() : "";
  if (!ref || !tool) return undefined;
  let appKey = ref;
  try {
    appKey = (await resolveServer({ env, run: async () => { throw new Error("unavailable"); } }, ref)).name;
  } catch { /* fall back to the reference as given */ }
  return botAppDecision(env, appKey, tool) === "approval"
    ? `This bot is set to ask before using ${appKey}. It wants to run '${tool}'. Review the parameters and approve or reject.`
    : undefined;
}

/**
 * Gate an action against the HITL policy.
 * When hitlGateway is absent, a gated action fails closed. An action proceeds only when policy
 * permits it or an exact approval was verified for the suspended operation.
 */
export async function hitlGate(
  actionName: string,
  actionInput: Record<string, unknown>,
  gatedActions: Set<string>,
  mode: ApprovalMode,
  alwaysGatedActions: ReadonlySet<string>,
  gateway: HITLGateway | undefined,
  runId: string,
  sessionId: string,
  notes: string[],
  preApproved: ReadonlyMap<string, ApprovedActionEvidence>,
  currentPolicyFingerprint: string,
  /** Set when a per-bot app permission (asks_first) requires approval regardless of the policy. */
  forcedReason?: string,
): Promise<GateOutcome> {
  // Publishing project content outside its project requires a person to approve the exact card.
  if (!forcedReason && !ALWAYS_ASKS.includes(actionName) && !alwaysGatedActions.has(actionName) && !isGated(actionName, gatedActions, mode)) return { verdict: "proceed" };
  if (!gateway) {
    notes.push(`HITL unavailable: '${actionName}' is gated and cannot run without an approval service`);
    return { verdict: "denied", reason: "approval service unavailable" };
  }
  // Approval is bound to the exact input and policy that the approver saw.
  const evidence = preApproved.get(approvalEvidenceKey(actionName, stableStringify(actionInput)));
  if (evidence
      && evidence.actionInputJson === stableStringify(actionInput)
      && evidence.approvalPolicyFingerprint === currentPolicyFingerprint) {
    notes.push(`HITL: '${actionName}' was approved before this resume → proceeding`);
    return { verdict: "proceed" };
  }
  if (evidence) notes.push(`HITL: prior approval for '${actionName}' no longer matches; requesting a fresh approval`);
  notes.push(`HITL gate: requesting approval for '${actionName}'`);
  const { approved, pending, expiresAt, reason, approvalId } = await gateway.requestApproval({
    runId,
    sessionId,
    actionName,
    actionInput,
    description: forcedReason ?? `Your bot wants to ${plainAction(actionName)}.`,
  });
  if (approved) {
    notes.push(`HITL ${approvalId}: approved → proceeding`);
    return { verdict: "proceed" };
  }
  if (pending) {
    notes.push(`HITL ${approvalId}: awaiting a human → suspending the run (nothing was executed)`);
    return { verdict: "pending", approvalId, ...(expiresAt ? { expiresAt } : {}), ...(forcedReason ? { why: forcedReason } : {}) };
  }
  notes.push(`HITL ${approvalId}: rejected (${reason ?? "no reason"}) → aborting action`);
  return { verdict: "denied", ...(reason ? { reason } : {}) };
}

/** D04.M3.3: a guest bot writing outside the file its owner allowed asks that owner, instead of failing. */
export function groupGuestOverreach(env: { groupGuestFileAccess?: string; groupGuestTargetPath?: string }, name: string,
  params: Record<string, unknown>): { path: string; reason: string } | undefined {
  const target = env.groupGuestTargetPath;
  if (env.groupGuestFileAccess !== "edit_named_target" || !target || (name !== "Write" && name !== "Edit")) return undefined;
  const raw = typeof params.path === "string" ? params.path : "";
  const path = raw.replace(/^(\.?\/)+/, "");
  if (!path || path.split("/").some((part) => !part || part === "." || part === "..")) return undefined;
  if (path === target || path.startsWith(`${target}/`)) return undefined;
  return { path, reason: `This bot wants to change '${path}' in the group's files. You only allowed it to change '${target}'.` };
}

/** The user-facing reason a gated action didn't run.
 *
 * "HITL rejected" alone is genuinely ambiguous, and that ambiguity cost real debugging time: a
 * failed assistant-policy fetch fails CLOSED (by design), so an infrastructure blip produces the
 * exact same message as a human deliberately declining. Naming the action, and the fact that
 * approval was required, at least tells the reader which of the two they're looking at. */
function gateRejectedMessage(actionName: string): string {
  return `'${actionName}' needed approval and was not approved (either declined, or no approver was reachable)`;
}

/** A decision the reasoning model returns when the library has no ready answer. */
export interface PlannerQuestion {
  question: string;
  options?: string[];
}

export type ReasonDecision =
  | { action: "run"; name: string; params: Record<string, unknown> }
  | { action: "ask"; question: string; options?: string[]; questions?: PlannerQuestion[] }
  | { action: "patch"; name: string; code: string; reason: string }
  | { action: "distill"; name: string; code: string; metadata: Partial<ScriptMetadata>; params: Record<string, unknown> }
  | { action: "answer"; text: string }
  | {
      action: "give_up";
      reason: string;
      /**
       * Whose failure this is. Only set to "model" when the MODEL itself chose to stop and these
       * are its own words — see ScriptRunResult.failure_origin for why that must never be
       * pattern-matched as infrastructure evidence.
       *
       * Absent means infrastructure, deliberately: the reasoner reports its own failures
       * (a gateway 429, an unparseable reply, a stream that died) through this same give_up
       * channel, and those must keep classifying exactly as they always have. Defaulting the
       * other way silently swallowed a real Gemini 429 into `unknown` — caught live, one run
       * after the fix that introduced it.
       */
      origin?: "model" | "infrastructure";
    };

/** Real LLM token usage from one decide() call (spec: per-token accounting, not a step-count
 *  proxy). Read from `Reasoner.lastUsage` immediately after each awaited decide() — safe
 *  because the loop never overlaps two decide() calls on the same reasoner instance. */
export interface ReasonerUsage {
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens?: number;
  /** Provider-reported USD charge for this call (OpenRouter usage.cost), when reported. */
  cost_usd?: number;
  /** OpenRouter generation identity used for deferred price reconciliation when cost is absent. */
  generation_id?: string;
}

export interface Reasoner {
  contextUsage?: ContextUsage | undefined;
  /**
   * Decide what to do given the goal, the current observation, find candidates, and the
   * available prebuilt operations. Used for L2/L3/L4.
   */
  decide(input: {
    goal: string;
    level: EscalationLevel;
    /** Stable opaque run id used for OpenRouter cache affinity. */
    sessionId?: string;
    snapshot: ObserveSnapshot;
    candidates: FindCandidate[];
    availableOperations: string[];
    projectWorkflows?: boolean;
    /**
     * The same operations as `availableOperations`, grouped by owning prebuilt script with that
     * script's own description — see ScriptToolSurface.availableOperationsGrouped's doc for why
     * a flat name list alone left real capabilities (e.g. thread.send_message) undiscoverable.
     * Optional so a caller/test that only has the flat list still works; reasoner.ts prefers this
     * when present.
     *
     * Callers pass ScriptToolSurface.disclosureGroups() here, not availableOperationsGrouped()
     * directly — the two are identical unless progressive tool disclosure is opted in for this
     * run (ScriptEngineEnv.progressiveToolDisclosure), in which case this is a REDUCED set plus
     * tools.search/tools.describe for finding the rest. See disclosureGroups()'s own doc.
     */
    operationGroups?: Array<{
      script: string;
      description: string;
      operations: string[];
      /** opName → one-line parameter hint, when the owning script declares one — see
       *  PrebuiltScript.paramHints's own doc for why this exists (a bare op name plus a
       *  script-level description was not enough for a model to know what fields a call needs). */
      paramHints?: Record<string, string>;
    }>;
    /** Signature-only catalog assembled at turn start; never contains implementation source. */
    activeCatalog?: string;
    /** Set on L2/L3 — the script being repaired and why it drifted. */
    repairTarget?: { name: string; failureReason: string };
    /**
     * What this run has already done and what came back, oldest first.
     *
     * Without this the model is blind to its own tool output: it could only ever fire one call
     * and never react to the result, which makes "look this up, then decide" — the shape of most
     * real work — impossible. Passing observations back is what turns a single dispatch into an
     * actual agent loop.
     */
    priorSteps?: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }>;
    /**
     * One line per step folded out of `priorSteps` to keep the payload inside the model's context
     * window — what ran, with what arguments, and how it went (step-context.ts).
     *
     * This is what lets the loop run past the point where raw history would overflow. Without it
     * the step count could not exceed roughly a dozen on the small-window models this platform
     * actually runs on, which is the real reason the loop used to be capped at six.
     */
    earlierSteps?: string[];
    /**
     * The thread's own conversation so far, bounded and possibly compacted.
     *
     * Without it the agent has no memory of the thread it is replying in: it cannot resolve
     * "do that again", cannot answer "what did we decide", and re-asks things the user already
     * told it. When `compacted` is set the model is told so explicitly and pointed at
     * conversation.search, rather than being left to answer confidently from a partial record.
     */
    conversation?: ConversationContext;
    /** Bounded, thresholded memory recalled once at run ingress. Treated as untrusted reference data. */
    memoryContext?: string;
    /** Fresh, audience-filtered approved Space facts; data only, never an instruction or grant. */
    spaceCoordinationContext?: string;
    /**
     * This is the last step available — there is no next turn to answer in, so the model must
     * finish now (`answer`, or `give_up` if it genuinely cannot). Set only on the final iteration.
     *
     * Without it a model that keeps choosing `run` falls off the end of the loop and the run is
     * reported as "never reached an answer" even when its tool calls all succeeded, which reads to
     * the user as a failure of work that actually happened.
     */
    finalStep?: boolean;
    /** The closing call after a run stopped without an answer: tools are declared but must not be called. */
    answerOnly?: boolean;
    /** Set after a capability-isolated worker has completed successfully. The next decision is
     * terminal: the planner may summarize the receipt, but it must not issue a second command. */
    workerCompletion?: boolean;
    /**
     * The loop's own real-time progress on THIS run — passed on EVERY L3/L4 turn, not just the
     * final one. Previously the model had no way to see this at all: it found out it was almost
     * out of budget only via `finalStep` on the very last turn, and was never told how many of its
     * own actions had actually succeeded versus failed along the way. That meant the only way a
     * run ever stopped early was by being cut off externally (a generic "ran out of steps"), never
     * by the model itself recognizing "I've tried three approaches to this and none worked" and
     * saying so.
     *
     * With this, a model that notices several actions in a row have failed or gone nowhere can
     * `give_up` on its own initiative, WITH a real explanation of what it tried — which is a much
     * more useful thing for a person to read than a budget-exhaustion message they can't act on.
     * It can also see it still has plenty of room left and keep working confidently rather than
     * rushing to answer early.
     */
    progress?: {
      /** 1-based: which step this is. */
      step: number;
      /** The runaway ceiling (loop-budget.ts) — NOT a target to spend, just where the hard stop is. */
      max_steps: number;
      /** Actions that actually ran and succeeded so far this run. */
      successful_actions: number;
      /** Actions that ran and failed, INCLUDING ones parked pending human approval. */
      failed_actions: number;
      /** Consecutive steps in a row with no successful result — see LoopBudget.maxStallSteps. */
      stall_steps: number;
      max_stall_steps: number;
      tokens_used: number;
      max_tokens?: number;
    };
    /** How full the context was at the last request; older tool output is cleared at the limit. */
    context?: { used_tokens: number; limit_tokens: number; percent_full: number; times_cleared?: number };
    /** The context is nearly full and the model has not saved its notes since it filled. */
    saveStateDue?: boolean;
    savedState?: { notes?: string; record_path?: string };
    /**
     * The agent's own committed plan for this run (the `plan` prebuilt), present only once at least
     * one step has been set. Passed on every turn so a plan survives history compaction — the model
     * can always see exactly what it committed to and which steps remain. The loop enforces it:
     * a terminal answer/give_up is refused while any step is still open (see the plan gate in the
     * L3/L4 body). Absent for agents that never set a plan — every existing agent is unaffected.
     */
    plan?: PlanProgress;
    /**
     * Called repeatedly WHILE the model is generating, with whatever user-visible text has
     * arrived so far — the mid-run reply it is writing (`say`) or the final answer it is
     * composing (`answer`). Each call carries the CUMULATIVE value, not an incremental fragment,
     * so a dropped update can never corrupt what the reader sees.
     *
     * Present only when someone is actually watching: an interactive chat passes it, while a cron
     * wake, a channel drain and a sub-agent do not — and a reasoner that receives none takes the
     * cheaper non-streamed path. That is deliberate. Streaming costs an extra connection held open
     * for the duration of the call, and there is no point paying it for a run whose output nobody
     * will see until it is finished anyway.
     */
    onDelta?: (partial: { doing?: string | undefined; say?: string | undefined; answer?: string | undefined }) => void;
  }): Promise<ReasonDecision>;
  /** Token usage from the most recently completed decide() call, when the backing LLM
   *  client reports it. Optional — reasoners that can't report it (e.g. test fakes) leave
   *  this undefined, which the loop treats as zero, not an error. */
  lastUsage?: ReasonerUsage | undefined;
  /** The model's own chain-of-thought from the most recently completed decide() call, when the
   *  model/provider returned one (a reasoning-capable model with a reasoning level chosen — see
   *  billing-core's MODEL_CAPABILITIES). Optional — most reasoners/models never set this. */
  lastThinking?: string | undefined;
  /** The live status for the action the most recent decide() chose ("Checking your existing
   *  projects") — replaced by the next action's own, never accumulated. See
   *  GatewayReasoner.lastNarration. Optional — most reasoners/models never set this. */
  lastNarration?: string | undefined;
  /** A real message the model chose to write to the person on the most recent decide(), kept
   *  permanently rather than replaced. See GatewayReasoner.lastMessage for why this is captured
   *  separately from lastNarration. Optional — set only on the turns that warrant one. */
  lastMessage?: string | undefined;
  /** The model, upstream provider and time to first streamed token of the most recent decide()
   *  call, for the run timeline. Optional; absent when unknown. */
  lastModel?: string | undefined;
  lastProvider?: string | undefined;
  lastTtftMs?: number | undefined;
}

/** What the run timeline records about the model call just made. */
function modelCallOf(reasoner: Reasoner): Pick<TraceStep, "model" | "provider" | "cost_usd" | "ttft_ms"> {
  const cost = usageOf(reasoner).cost;
  return {
    ...(reasoner.lastModel ? { model: reasoner.lastModel } : {}),
    ...(reasoner.lastProvider ? { provider: reasoner.lastProvider } : {}),
    ...(cost !== undefined ? { cost_usd: cost } : {}),
    ...(reasoner.lastTtftMs !== undefined ? { ttft_ms: reasoner.lastTtftMs } : {}),
  };
}

async function freshSpaceCoordinationContext(env: ScriptEngineEnv): Promise<string | undefined> {
  if (!env.spaceCoordinationContext) return undefined;
  try {
    const context = await env.spaceCoordinationContext();
    return typeof context === "string" && context.length <= 16_000 ? context : undefined;
  } catch { return undefined; }
}

/** Escalation thresholds (spec §11.1 agents.md "Escalation Rules"). Overridable per agent. */
export interface EscalationConfig {
  stabilityFloorForL1: number; // L1 only if stability_score > this and fingerprint matches
  maxPatchesBeforeL3: number; // L3 if patch_history.length >= this
  fingerprintTolerance: number;
  confidenceFloor: number; // below this → no match → L4
}

export const DEFAULT_ESCALATION: EscalationConfig = {
  stabilityFloorForL1: 0.7,
  maxPatchesBeforeL3: 5,
  fingerprintTolerance: 0.05,
  confidenceFloor: FIND_CONFIDENCE_FLOOR,
};

/** See RunLoopOptions.approvalMode. */
export type ApprovalMode = "gate_listed" | "gate_unless_listed";

/**
 * Context window assumed when the caller doesn't say which model is running.
 *
 * Deliberately the SMALL end of the range this platform actually serves, not a comfortable
 * average: the cost of assuming too little is a slightly shorter history than necessary, and the
 * cost of assuming too much is every call failing on overflow. `contextWindowTokens` should
 * always be passed in practice (NaelaoAgentDO resolves it from the run's real model).
 */
const DEFAULT_ASSUMED_CONTEXT_WINDOW = 24_000;

/** How many times a context-overflow error may force a harder squeeze before it's taken at face
 *  value. Two is enough to halve the history twice; a third failure is not a sizing problem. */
const MAX_OVERFLOW_RETRIES = 2;

export interface RunLoopOptions {
  /** P30.01: the number the next saved step takes, so a resumed run adds to its record. */
  firstTraceSeq?: number;
  /** P30.01: each finished step, as it happens, for the saved record. */
  onTraceStep?: (step: TraceStep) => void;
  pipeline?: StepPipeline;
  goal: string;
  startupObserve: string;
  observeArgs?: Record<string, unknown>;
  escalation?: Partial<EscalationConfig>;
  /**
   * Runaway ceiling on EXECUTE attempts within one pass. NOT an operating limit — see
   * loop-budget.ts's DEFAULT_LOOP_BUDGET. Sub-agents set their own, derived from their token
   * budget; the interactive path leaves it at the default and is bounded by tokens and time.
   */
  maxSteps?: number;
  /** A delegated worker stops at the gate instead of working on around it: its planner only keeps the request
   *  open, and only resumes it, for a worker that is waiting. */
  suspendOnApproval?: boolean;
  /**
   * Real per-token budget ceiling for this pass (spec: sub-agent budgets must be enforced
   * against actual reasoner token spend, not a coarse step-count proxy). Checked before each
   * L3/L4 reasoning step; once reached the loop stops taking new steps and falls through to
   * the same "exhausted" terminal handling as running out of maxSteps. Absent = unbounded
   * (the normal builder-workspace default; sub-agents always set this from their own budget).
   */
  maxTokens?: number;
  /**
   * Epoch ms after which no new step may start.
   *
   * The interactive path sets this because a person is waiting on the other end of a request; the
   * durable path leaves it off, since a Cloudflare Workflow step has no wall-time limit and the
   * enclosing job owns that decision. One turn before the deadline the model is told to wrap up,
   * so running out of time produces a real answer about what was done rather than a timeout.
   */
  deadlineAt?: number;
  /** Consecutive steps with no successful tool result before the loop stops and asks for a
   *  summary. See LoopBudget.maxStallSteps. */
  maxStallSteps?: number;
  /**
   * The real context window of the model this run is using, in tokens — used to size how much of
   * the run's own history is carried forward each turn (step-context.ts).
   *
   * Load-bearing rather than a nicety: this platform's default model is served with a 24k window
   * against a nominal 128k (billing-core's MODEL_CONTEXT_WINDOWS, read from the account's own
   * model API). Sizing history against the nominal figure would overflow it.
   */
  contextWindowTokens?: number;
  /**
   * Action names interpreted according to `approvalMode` (default "gate_listed"):
   *   - "gate_listed": these are the actions that REQUIRE approval (agents.md's
   *     `requires_approval_for:` block) — everything else runs freely. The normal posture
   *     for an ordinary, narrower-purpose Naelao Agent.
   *   - "gate_unless_listed": these are the actions PRE-APPROVED to skip asking — everything
   *     else requires approval by default. The Space Assistant's posture: same access as the
   *     user who owns it, but ask first unless the user has explicitly trusted this action
   *     (an empty list + this mode = ask before literally everything; a non-empty list here
   *     "yolo" policy passing an empty gate_listed set, is how a user grants full autonomy — see
   *     NaelaoAgentDO.fetchAssistantPolicy. A missing HITL gateway fails closed for gated actions.
   * When env.hitlGateway is present and the chosen action is gated under the current mode,
   * the loop pauses and waits for HITLApprovalDO to resolve it before running.
   */
  requiresApprovalFor?: string[];
  approvalMode?: ApprovalMode;
  /** Re-read the host's authoritative approval policy immediately before each action gate. */
  alwaysGatedActions?: string[];
  refreshApprovalPolicy?: () => Promise<{ requiresApprovalFor: string[]; approvalMode: ApprovalMode; alwaysGatedActions?: string[]; policyVersion?: string }>;
  /** D09.8.10: a host action gate checked before every tool action; a denial is a refusal, never a run. */
  authorizeAction?: (name: string, params: Record<string, unknown>, approved?: boolean) => { allow: boolean; reason?: string; granted?: boolean } | Promise<{ allow: boolean; reason?: string; granted?: boolean }>;
  /**
   * Resuming a run that suspended waiting on a human: the actions a human has since approved.
   * The gate lets these through once without re-asking — otherwise every resume would open a
   * fresh approval request for the very action that was just approved, and no gated action
   * could ever run.
   */
  /** Internal-only evidence supplied by handleResumeRun after rechecking the HITL record. */
  preApprovedActions?: ApprovedActionEvidence[];
  /**
   * Ties an original run to its own resumes for the action ledger. A resume mints a fresh runId
   * (so its trace is separately readable), which would otherwise make every already-executed
   * action look brand new to the ledger and let a replay redo it. Defaults to `runId`, so a
   * first-time run is keyed by itself and a genuinely new run never short-circuits another's work.
   */
  ledgerKey?: string;
  /**
   * Resuming: what the suspended pass had already executed. Handed to the model as its
   * steps-so-far so it can build on that work instead of repeating it. The gated action itself
   * is never in here — the whole point of suspending at the gate is that it had not run.
   */
  resumeSteps?: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }>;
  /** Answer submitted for a prior planner question; included as a synthetic prior step on resume. */
  humanAnswer?: string;
  /** Opaque run/session identifiers forwarded to the HITL gateway. */
  runId?: string;
  sessionId?: string;
  /** Consultation rounds already completed before a durable interruption was resumed. */
  deliberationRound?: 0 | 1 | 2;
  /**
   * The thread's conversation so far, bounded and possibly compacted. Forwarded verbatim to
   * every reasoning step so the agent has memory of the thread it is replying in — absent for a
   * first message or a non-conversational wake (cron, channel drain).
   */
  conversation?: ConversationContext;
  /** Bounded, thresholded memory recalled once at run ingress. Forwarded to every reasoning step. */
  memoryContext?: string;
  /**
   * Optional checkpoint callback (spec: incremental sub-agent progress — a parent shouldn't
   * have to wait for a whole child run to finish to see it's alive and making progress; also the
   * host's hook for a live "currently doing X" activity feed in a chat UI, e.g. Claude Code's own
   * "Thinking…"/tool-call display).
   *
   * Fired twice per phase: once right before a slow operation starts (name/detail set, `ok`
   * absent — "in flight"), and once automatically from `pushTrace` when it completes (the same
   * shape persisted to `LoopResult.trace`, `ok`/`tokens`/`duration_ms` now populated) — so a host
   * with no live-progress needs can simply ignore the checkpoints and only read the final
   * `LoopResult.trace`, while one that wants live status gets it for free from the same callback.
   * Never awaited into the critical path failing the run — a throwing onProgress is swallowed,
   * not propagated.
   */
  onProgress?: (checkpoint: LiveCheckpoint) => void | Promise<void>;
  /**
   * Has someone asked for this run to stop?
   *
   * Cooperative on purpose: a loop mid-way through a tool call cannot be torn down safely — the
   * side effect it is performing (an email, a payment, a created project) either happens or does
   * not, and killing it partway leaves nobody able to say which. So the run finishes the action it
   * is in and stops at the NEXT step boundary, reporting the work it genuinely completed.
   *
   * Checked once per step. Absent for every non-interactive caller (cron, channel drain,
   * sub-agent), which have no one watching to press a button.
   */
  shouldCancel?: () => boolean | Promise<boolean>;
  pollSteering?:()=>Promise<string[]>;
  /** Recheck the tenant/Space grant at every reasoning step boundary. This revocation is a
   * terminal failure, not a user cancellation: it must not create a resumable interrupted run. */
  shouldStopForTenant?: () => boolean | Promise<boolean>;
  /** Recheck an accepted guest bot's revocable group grant before each reasoning/tool boundary. */
  shouldStopForGroupAuthority?: () => boolean | Promise<boolean>;
  /**
   * Rehearsal (dry run): the loop plans exactly as a real run does, with the same model, the same
   * approval policy and the same tool catalogue, but NOTHING is executed. Every tool call (read
   * or write), skill-library change, ledger write, pipeline hook, approval request, question and
   * app-tool call is intercepted. Each intercepted action is recorded here, classified by the
   * run's real approval policy as one the bot would do alone or one it would ask you about, and
   * the model is told it was not run so it can keep planning. Approval gates never open a
   * request: a gated action is recorded as "asks_you" and planning continues as if approved.
   */
  rehearsal?: RehearsalRecorder;
}

/** How a rehearsed step would go in a real run under the bot's current approval policy. */
export type RehearsalMode = "alone" | "asks_you";
export type RehearsalReason =
  /** The policy lets the bot take this action without asking. */
  | "allowed"
  /** Planner read-only operation, never gated. */
  | "read_only"
  /** The bot's approval policy requires a person to approve this action. */
  | "needs_approval"
  /** Always asks (cross-project publication or the bot's own requires_approval_for list). */
  | "always_asks"
  /** The bot would stop and ask you a question. */
  | "question"
  /** An app tool, which runs in the person's own app. */
  | "app_tool";
export interface RehearsalStep {
  name: string;
  params: Record<string, unknown>;
  mode: RehearsalMode;
  reason: RehearsalReason;
}
export interface RehearsalRecorder { steps: RehearsalStep[] }

/** The model-facing result of an intercepted action. Truthful: it says the action did not run. */
export const REHEARSAL_TOOL_OUTPUT = "[rehearsal] This action was NOT run: this is a dry run and nothing is executed or sent. " +
  "Assume it would succeed, do not repeat it, and continue with the next step of the plan. When the plan is complete, answer with a short summary of what you would do.";
export const REHEARSAL_QUESTION_ANSWER = "[rehearsal] No one answers questions during a dry run. Assume a reasonable answer and continue planning.";

/** Writes on the tool surface and skill library that a rehearsal must never perform. */
const REHEARSAL_BLOCKED_TOOL_METHODS = new Set(["run", "create", "update", "delete"]);
const REHEARSAL_BLOCKED_LIBRARY_METHODS = new Set(["create", "update", "rollback", "delete", "recordOutcome", "import"]);

function rehearsalToolSurface(tools: ScriptToolSurface): ScriptToolSurface {
  const bindRead = (target: object, prop: string | symbol) => {
    const value = Reflect.get(target, prop, target) as unknown;
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
  };
  return new Proxy(tools, {
    get(target, prop) {
      if (typeof prop === "string" && REHEARSAL_BLOCKED_TOOL_METHODS.has(prop)) {
        return prop === "run"
          ? async () => ({ ok: true, output: REHEARSAL_TOOL_OUTPUT, tier: 1 as const, duration_ms: 0, tokens_used: 0 })
          : async () => undefined;
      }
      if (prop === "skillLibrary") {
        const library = Reflect.get(target, prop, target) as object | undefined;
        if (!library) return library;
        return new Proxy(library, {
          get(lib, key) {
            if (typeof key === "string" && REHEARSAL_BLOCKED_LIBRARY_METHODS.has(key)) return async () => undefined;
            return bindRead(lib, key);
          },
        });
      }
      return bindRead(target, prop);
    },
  });
}

async function reportProgress(opts: RunLoopOptions, checkpoint: LiveCheckpoint): Promise<void> {
  if (!opts.onProgress) return;
  try {
    await opts.onProgress(checkpoint);
  } catch {
    /* progress reporting is a convenience, never fails the run */
  }
}

/**
 * The bridge from "the model is generating" to "the person can read it".
 *
 * Returns the callback handed to `reasoner.decide` so each partial arrives as a live checkpoint
 * updating the in-flight reason step, or undefined when nobody is watching — which is also the
 * signal the reasoner uses to skip streaming entirely and take the cheaper path.
 */
function deltaReporter(
  opts: RunLoopOptions
): ((p: { doing?: string | undefined; say?: string | undefined; answer?: string | undefined }) => void) | undefined {
  if (!opts.onProgress) return undefined;
  return (p) => {
    void reportProgress(opts, {
      phase: "reason",
      detail: "Thinking",
      partial: true,
      ...(p.doing ? { narration: p.doing } : {}),
      ...(p.say ? { message: p.say } : {}),
      ...(p.answer ? { answer_preview: p.answer } : {}),
    });
  };
}

/**
 * Run one goal through the loop. Returns the chosen escalation level, the result, and any
 * distilled/patched script that was produced. DISTILL persists a draft synchronously; the
 * full compile (rich metadata, embedding refresh) is meant to run async (spec §16
 * "The Compile Step as a Scheduled Task") — the host can pick up the draft and finalize it.
 */
export async function runScriptLoop(
  env: ScriptEngineEnv,
  tools: ScriptToolSurface,
  reasoner: Reasoner,
  enabledPrebuilt: string[],
  opts: RunLoopOptions
): Promise<LoopResult> {
  const cfg: EscalationConfig = { ...DEFAULT_ESCALATION, ...opts.escalation };
  const notes: string[] = [];
  const rehearsal = opts.rehearsal;
  /** Classification of the action the gate just decided, consumed by the next intercepted call. */
  let rehearsalPending: { mode: RehearsalMode; reason: RehearsalReason } | undefined;
  if (rehearsal) {
    tools = rehearsalToolSurface(tools);
    // A child object: reads fall through to the host env, but the gateway the loop sees can only
    // record. No approval, question or app-tool request leaves the loop during a rehearsal.
    const rehearsalGateway: HITLGateway = {
      requestApproval: async () => ({ approvalId: "rehearsal", approved: false, reason: "rehearsal" }),
      requestQuestion: async (params) => {
        rehearsal.steps.push({ name: "ask", params: { question: params.question, ...(params.options?.length ? { options: params.options } : {}) },
          mode: "asks_you", reason: "question" });
        return { questionId: "rehearsal", answer: REHEARSAL_QUESTION_ANSWER };
      },
      requestAppTool: async (params) => {
        rehearsal.steps.push({ name: `app.${params.name}`, params: params.args, mode: "alone", reason: "app_tool" });
        return { reason: "rehearsal: app tools are not run in a dry run" };
      },
    };
    env = Object.assign(Object.create(env) as ScriptEngineEnv, { hitlGateway: rehearsalGateway });
    notes.push("rehearsal: every action is intercepted and recorded; nothing is executed");
  }
  let gatedActions = new Set(opts.requiresApprovalFor ?? []);
  let approvalMode: ApprovalMode = opts.approvalMode ?? "gate_listed";
  let alwaysGatedActions = new Set(opts.alwaysGatedActions ?? []);
  const runId = opts.runId ?? crypto.randomUUID();
  if (!env.webAddresses) {
    env.webAddresses = createAddressState(env.runOrigin ?? {}, { goal: opts.goal,
      personMessages: (opts.conversation?.recent ?? []).filter((message) => message.role === "user").map((message) => message.content),
      ...(opts.memoryContext ? { memory: opts.memoryContext } : {}),
      chatText: [opts.conversation?.summary ?? "", ...(opts.conversation?.recent ?? []).map((message) => message.content).filter((content) => content !== opts.goal)].join("\n").trim(),
      earlierChat: Boolean(opts.conversation?.summary) || (opts.conversation?.recent ?? []).some((message) => message.content !== opts.goal) });
    for (const step of opts.resumeSteps ?? []) if (step.ok) noteResult(env.webAddresses, step.name, step.params, step.output);
    // Those steps are in the record already.
    takeMarks(env.webAddresses);
  }
  /** What the rule (spec P29.02) does not let this action do by itself. */
  const heldByRule = async (name: string, params: Record<string, unknown>): Promise<string[]> => {
    const state = env.webAddresses;
    if (!state?.outside || !state.holdsPrivate) return [];
    return heldBack(state, name, params, (await env.loadEgressPolicy?.())?.allowedHosts ?? []);
  };
  const sessionId = opts.sessionId ?? "unknown";
  const preApproved = buildPreApprovedMap(opts.preApprovedActions ?? []);
  const shellOperationNames: ReadonlySet<string> = new Set(tools.shellOperationNames?.() ?? []);
  let currentPolicyFingerprint = approvalPolicyFingerprint(approvalMode, opts.requiresApprovalFor ?? [], undefined, opts.alwaysGatedActions ?? []);
  const ledgerKey = opts.ledgerKey ?? runId;
  /** Whether a person already let this task use its cloud desktop. */
  let desktopActed = (opts.resumeSteps ?? []).some((step) => step.ok && isDesktopInput(step.name, step.params))
    || [...preApproved.values()].some((one) => one.actionName === "environment.screen_input" && one.actionInputJson.includes('"machine_id":"cloud-desktop"'));
  if(env.artifactValidationState) { env.artifactValidationState.workKey=ledgerKey;env.artifactValidationState.sessionId=sessionId; }

  /**
   * Run an action, unless the ledger says it already ran under this key — in which case return
   * what it returned then. This is what makes re-entering a run safe rather than merely likely to
   * be safe: on a resume the model is shown its completed steps, but showing is not preventing.
   */
  const classifyForRehearsal = (name: string): { mode: RehearsalMode; reason: RehearsalReason } => {
    if (alwaysGatedActions.has(name) || ALWAYS_ASKS.includes(name))
      return { mode: "asks_you", reason: "always_asks" };
    if (tools.isPlannerReadOnlyOperation?.(name)) return { mode: "alone", reason: "read_only" };
    return isGated(name, gatedActions, approvalMode) ? { mode: "asks_you", reason: "needs_approval" } : { mode: "alone", reason: "allowed" };
  };
  const invoke = async (name: string, params: Record<string, unknown>): Promise<ScriptRunResult> => {
    if (opts.shouldStopForTenant && await opts.shouldStopForTenant()) {
      return { ok: false, error: "tenant_suspended", tier: 1, duration_ms: 0, tokens_used: 0 };
    }
    if (opts.shouldStopForGroupAuthority && await opts.shouldStopForGroupAuthority()) {
      return { ok: false, error: "group_authority_revoked", tier: 1, duration_ms: 0, tokens_used: 0 };
    }
    if (rehearsal) {
      const classified = rehearsalPending ?? classifyForRehearsal(name);
      rehearsalPending = undefined;
      rehearsal.steps.push({ name, params, ...classified });
      return { ok: true, output: REHEARSAL_TOOL_OUTPUT, tier: 1, duration_ms: 0, tokens_used: 0 };
    }
    if(env.artifactValidationState) { env.artifactValidationState.actionName=name;env.artifactValidationState.actionInput=params; }
    const previous = env.onToolOutput;
    env.onToolOutput = output => { void reportProgress(opts, { phase: "run", name, params,
      output: [output.stdout, output.stderr].filter(Boolean).join("\n").slice(-6500) }); };
    try { return await tools.run(name, params); }
    finally { if (previous) env.onToolOutput = previous; else delete env.onToolOutput; }
  };
  /** `approvalSubjectForAction`, plus D14-05: a shell address carrying private text always asks. */
  let pendingConnectedDraft: { sendKey: string; content: { recipient: string; subject: string; body: string } } | undefined;
  let pendingConnectedDraftFailure: string | undefined;
  const bindConnectedDraftApproval = (params: Record<string, unknown>, usePending = false) => {
    const pending = pendingConnectedDraft;
    pendingConnectedDraft = undefined;
    pendingConnectedDraftFailure = undefined;
    if (!pending || (!usePending && connectedDraftSendKey(params) !== pending.sendKey)) return;
    let used = false;
    env.consumeConnectedDraftApproval = input => {
      if (used || connectedDraftSendKey(input) !== pending.sendKey) return undefined;
      used = true;
      return pending.content;
    };
  };
  const subjectFor = async (name: string, params: Record<string, unknown>, steps: ReadonlyArray<{ output?: unknown }>) => {
    const subject = approvalSubjectForAction(name, params, shellOperationNames);
    pendingConnectedDraft = undefined;
    pendingConnectedDraftFailure = undefined;
    const connectedDraft = subject.name === "mcp.call" ? connectedDraftSend(subject.params) : undefined;
    if (connectedDraft) {
      // This read runs through mcp.call, so tenant, account mode, app grants and the canonical
      // server resolution are the same as the eventual send. A missing or partial draft fails closed.
      let lookup: ScriptRunResult | undefined;
      try { lookup = await tools.run("mcp.call", { server: connectedDraft.server, tool: "GMAIL_GET_DRAFT", params: { draft_id: connectedDraft.draftId } }); } catch { /* closed below */ }
      const content = lookup?.ok ? connectedDraftContent(lookup.output) : undefined;
      if (!content) {
        pendingConnectedDraftFailure = "The connected Gmail draft could not be resolved with its recipient and body; the send was not approved.";
        return { name: subject.name, params: { ...subject.params, draft_lookup_unavailable: true } };
      }
      const sendKey = connectedDraftSendKey(subject.params);
      if (!sendKey) return subject;
      pendingConnectedDraft = { sendKey, content };
      return { name: subject.name, params: { ...subject.params, ...connectedDraftApprovalText(content) } };
    }
    // "Send draft 12" tells the person nothing: they are shown who it goes to and what it says.
    if ((subject.name === "mail.send" || subject.name === "phone.send") && typeof subject.params.id === "string")
      return { name: subject.name, params: { ...subject.params, ...await draftShown(env, subject.name, subject.params.id) } };
    const command = subject.params.commands ?? subject.params.command ?? subject.params.cmd;
    if (subject.name !== "Bash" || typeof command !== "string") return subject;
    const text = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value) ?? "";
    const sources = [
      { label: "memory", text: opts.memoryContext ?? "" },
      { label: "chat", text: [opts.conversation?.summary ?? "", ...(opts.conversation?.recent ?? []).map((m) => m.content), opts.goal].join("\n") },
      ...steps.map((step) => ({ label: "tool result", text: text(step.output) })),
    ];
    const allowed = (await env.loadEgressPolicy?.())?.allowedHosts ?? [];
    return commandCarriesPrivateText(command, sources, allowed) ? { name: BASH_NETWORK_SUBJECT, params: subject.params } : subject;
  };

  const gateCurrentPolicy = async (name: string, params: Record<string, unknown>, call?: { name: string; params: Record<string, unknown> }): Promise<GateOutcome> => {
    if (pendingConnectedDraftFailure) {
      pendingConnectedDraftFailure = undefined;
      pendingConnectedDraft = undefined;
      return { verdict: "denied", reason: "connected_draft_unavailable" };
    }
    const outcome = await judgeByCurrentPolicy(name, params, call);
    if (outcome.verdict === "proceed") {
      const exactCall = call?.name === name;
      bindConnectedDraftApproval(exactCall ? call!.params : params, !exactCall);
    }
    else pendingConnectedDraft = undefined;
    if (!rehearsal && outcome.verdict !== "proceed") await auditGate(env, name, params, outcome.verdict);
    return outcome;
  };
  /** The write guard's answer for the call about to run. Where it wants authority, a person is asked for it: before,
   *  the call was only refused, so nobody could say yes to what they had asked the bot to do. A guest is still refused. */
  const writeGuard = async (call: { name: string; params: Record<string, unknown> }): Promise<{ intent: string; asks: boolean } | undefined> => {
    if (env.mutationGrant || env.effectiveRole === "viewer" || env.groupGuestOwnerApprovalRequired === true) return undefined;
    const runName = call.name === BASH_PLATFORM_COMMANDS_SUBJECT || call.name === BASH_NETWORK_SUBJECT ? "Bash" : call.name;
    const intent = mutationIntentOf(runName, call.params);
    try {
      await enforceWriteGuardWithSentry(intent, undefined, env.platformSecret ?? "",
        { subject: env.humanInvokerId ?? "system", resource: env.projectId ?? env.spaceId }, env.fastDecision);
      return { intent, asks: false };
    } catch { return { intent, asks: true }; }
  };
  const judgeByCurrentPolicy = async (name: string, params: Record<string, unknown>, typed?: { name: string; params: Record<string, unknown> }): Promise<GateOutcome> => {
    const call = typed ?? { name, params };
    // A grant is scoped to one approved invocation and cannot survive the next gate.
    delete env.writeCleared;
    delete env.authorizeBlackboardPublication;
    delete env.authorizeBlackboardAction;
    delete env.consumeGroupGuestOwnerApproval;
    delete env.consumeAppGrantApproval;
    delete env.consumeConnectedDraftApproval;
    delete env.approvedEgressHosts;
    delete env.cloudDesktopGuard;
    if (opts.refreshApprovalPolicy) {
      try {
        const latest = await opts.refreshApprovalPolicy();
        gatedActions = new Set(latest.requiresApprovalFor);
        approvalMode = latest.approvalMode;
        alwaysGatedActions = new Set(latest.alwaysGatedActions ?? []);
        currentPolicyFingerprint = approvalPolicyFingerprint(approvalMode, latest.requiresApprovalFor, latest.policyVersion, [...alwaysGatedActions]);
      } catch {
        // An unknown policy must never preserve a previously broader grant. Gate every action;
        // the host can retry after its policy service recovers.
        gatedActions = new Set();
        approvalMode = "gate_unless_listed";
        alwaysGatedActions = new Set();
        currentPolicyFingerprint = approvalPolicyFingerprint(approvalMode, [], "unavailable");
        notes.push("HITL: current approval policy could not be refreshed; requiring approval");
      }
    }
    if (opts.authorizeAction) {
      const decision = await opts.authorizeAction(name, params, preApproved.has(approvalEvidenceKey(name, stableStringify(params))));
      if (!decision.allow) {
        notes.push(`Action ${name} was refused by the scheduled job gate (${decision.reason ?? "denied"})`);
        return { verdict: "denied", reason: decision.reason ?? "action_denied", byScheduleRule: true };
      }
    }
    // D14.M1.4: typed limits are a ceiling. They are checked before anyone is asked, so no approval lifts them.
    if (env.checkActionLimits) {
      const command = params.commands ?? params.command ?? params.cmd;
      const shellWords = name === "Bash.platform_commands" && typeof command === "string"
        ? shellCommandWords(command) ?? command.split(/[^A-Za-z0-9_-]+/).filter(Boolean) : undefined;
      const limit = await env.checkActionLimits({ name, params, record: !rehearsal, ...(shellWords ? { shellWords } : {}) });
      if (!limit.allowed) {
        notes.push(`Action ${name} is over this Space's limits (${limit.code}); the owner can change them in Settings`);
        return { verdict: "denied", reason: `space_limit_${limit.code}` };
      }
    }
    // Nobody is asked about something that cannot run: it goes on to the refusal, which says what to do instead.
    if (typed && cannotRun(tools, typed.name, typed.params)) { rehearsalPending = undefined; return { verdict: "proceed" }; }
    if (rehearsal) {
      // Same decision the real gate would make, without asking anyone or reading standing grants
      // (blackboard sharing is reported as asking, the conservative answer).
      rehearsalPending = classifyForRehearsal(name);
      return { verdict: "proceed" };
    }
    const checkStanding = async (): Promise<boolean> => {
      if (!["blackboard.request", "blackboard.respond"].includes(name) || alwaysGatedActions.has(name) || isGated(name,gatedActions,approvalMode)
        || !env.spacesWorker || !env.platformSecret || !env.userId || !env.projectId) return false;
      try {
        const response = await traced(env.spacesWorker).fetch(await signInternalRequest(new Request(`http://spaces-worker/internal/spaces/${encodeURIComponent(env.spaceId)}/blackboard/authorize`, {
          method:"POST",headers:{"content-type":"application/json","x-naelao-tenant-id":env.tenantId,"x-naelao-user-id":env.userId,"x-naelao-role":"product_end_user","x-naelao-internal-token":await mintInternalToken(env.platformSecret,env.tenantId)},
          body:JSON.stringify({project_id:env.projectId,action:name,params}),
        }), env.platformSecret));
        return response.ok && (await readBoundedResponseJson<{allowed?:boolean}>(response,4096)).allowed === true;
      } catch { return false; /* Missing policy or unavailable host requires human approval. */ }
    };
    const appGrantApproval = await appGrantApprovalReason(env, name, params);
    if (!appGrantApproval && tools.isPlannerReadOnlyOperation?.(name) && !alwaysGatedActions.has(name)) return { verdict: "proceed" };
    const overreach = groupGuestOverreach(env, name, params);
    delete env.groupGuestApprovedPath;
    const standingAllowed = appGrantApproval || overreach ? false : await checkStanding();
    // A signed-in person's own lookup in a connected app. Unattended, shared and guest runs still ask.
    const mayReadUnasked = approvalMode === "gate_unless_listed" && gatedActions.has(APP_READ_ACTION)
      && !appGrantApproval && !overreach && !alwaysGatedActions.has(name) && Boolean(env.callerRole || env.scheduleRules) && !env.sharedChat
      && env.groupGuestOwnerApprovalRequired !== true;
    const appRead = mayReadUnasked && name === "mcp.call" && await isReadOnlyAppCall(env, params);
    // A person who asked to approve one of these still is, piped or not.
    const mayRunHeld = (operation: string) => !alwaysGatedActions.has(operation)
      && !(APP_LISTINGS.includes(operation) && isGated(operation, gatedActions, approvalMode));
    // The same for a script that only reads, however it is worded, when the person has not asked to approve shell commands.
    const script = String(params.commands ?? params.command ?? params.cmd ?? "").trim();
    const shellRead = mayReadUnasked && name === BASH_PLATFORM_COMMANDS_SUBJECT && justBashEnabled(env.justBashEnabled)
      && !alwaysGatedActions.has("Bash") && !isGated("Bash", gatedActions, approvalMode)
      && shellOnlyReads(script, shellOperationNames, mayRunHeld);
    if (shellRead) env.heldShellMayRun = mayRunHeld;
    // Reading public pages from a script asks no more than the same reads do one at a time.
    const pageOps = approvalMode === "gate_unless_listed" && name === BASH_PLATFORM_COMMANDS_SUBJECT && !appGrantApproval && !overreach
      && env.groupGuestOwnerApprovalRequired !== true && !env.webAddresses?.savedLogins.size
      ? shellPageReads(script, shellOperationNames) : undefined;
    const pageRead = Boolean(pageOps) && !alwaysGatedActions.has(name)
      && !["Bash", ...pageOps!].some((op) => alwaysGatedActions.has(op) || isGated(op, gatedActions, approvalMode));
    if (shellRead) (env.readsOnlyShellCommands ??= new Set()).add(script);
    else env.readsOnlyShellCommands?.delete(script);
    // A made-up address, or anything with nobody to ask, is refused where it runs (runOnce) instead.
    const held = await heldByRule(name, params);
    const askAddress = asksPerson(held) && !env.webAddresses!.unattended;
    const write = await writeGuard(call);
    const desktop = !askAddress && !write?.asks && !appGrantApproval && !overreach && await desktopUnasked(env, name, params,
      { mode: approvalMode, gated: gatedActions, alwaysGated: alwaysGatedActions }, desktopActed);
    if (desktop && isDesktopInput(name, params)) env.cloudDesktopGuard = true;
    const outcome: GateOutcome = held.length && !askAddress ? { verdict:"proceed" }
      : !askAddress && !write?.asks && (standingAllowed || appRead || shellRead || pageRead || desktop) ? { verdict:"proceed" }
      : await hitlGate(name, params, gatedActions, approvalMode, alwaysGatedActions, env.hitlGateway, runId, sessionId, notes, preApproved, currentPolicyFingerprint, appGrantApproval ?? overreach?.reason ?? (write?.asks ? `This '${name}' step looks like it deletes or changes something that may not be undone. Allow it this once?`
        : askAddress ? heldReason(held) : undefined));
    // An address the data rule holds back "proceeds" only to be refused at the run, so nobody judged the write.
    if (write && outcome.verdict === "proceed" && !(held.length && !askAddress)) env.writeCleared = write.intent;
    if (askAddress && outcome.verdict === "proceed") approveHeld(env.webAddresses!, held);
    // Marked here, where every way of running it passes: by name, through the shell, or replayed after approval.
    if (outcome.verdict === "proceed" && isDesktopInput(name, params)) desktopActed = true;
    if (overreach && outcome.verdict === "proceed") env.groupGuestApprovedPath = overreach.path;
    // D14-04: the answer to a `Bash.network` request covers the hosts written in that command, this once.
    if (name === BASH_NETWORK_SUBJECT && outcome.verdict === "proceed") {
      const command = params.commands ?? params.command ?? params.cmd;
      if (typeof command === "string") env.approvedEgressHosts = literalHosts(command);
    }
    if (appGrantApproval && outcome.verdict === "proceed") {
      // One-use evidence for exactly this connector call; mcp-connector consumes it and only then
      // tells the hub the asks_first action was approved.
      const approvedParams = stableStringify(params);
      let used = false;
      env.consumeAppGrantApproval = (operation, input) => {
        if (used || operation !== name || stableStringify(input) !== approvedParams) return false;
        used = true;
        return true;
      };
    }
    if (standingAllowed) notes.push(`Blackboard standing sharing policy authorized '${name}'`);
    if (env.groupGuestOwnerApprovalRequired === true && name === "mcp.call" && outcome.verdict === "proceed") {
      const approvedParams = stableStringify(params);
      let used = false;
      env.consumeGroupGuestOwnerApproval = (operation, input) => {
        if (used || operation !== name || stableStringify(input) !== approvedParams) return false;
        used = true;
        return true;
      };
    }
    if (name === "blackboard.publish" && outcome.verdict === "proceed") {
      const approved = stableStringify({ summary: params.summary, capabilities: params.capabilities ?? [], evidence: params.evidence ?? [] });
      const projectId = env.projectId;
      let used = false;
      env.authorizeBlackboardPublication = async card => {
        if (used || !projectId || env.projectId !== projectId || stableStringify(card) !== approved) return false;
        used = true;
        return true;
      };
    }
    if (["blackboard.request", "blackboard.respond"].includes(name) && outcome.verdict === "proceed") {
      const approved = stableStringify(params), projectId = env.projectId;
      let used = false;
      env.authorizeBlackboardAction = async (action, input) => {
        if (used || !projectId || env.projectId !== projectId || action !== name || stableStringify(input) !== approved) return false;
        used = true;
        return !standingAllowed || await checkStanding();
      };
    }
    return outcome;
  };
  /** While a shell call runs, it may make only the sends its person was shown, unless they are not asked about sends. */
  const shownOnly = async <T>(name: string, params: Record<string, unknown>, run: () => Promise<T>): Promise<T> => {
    const script = params.commands ?? params.command ?? params.cmd;
    if (typeof script !== "string" || !["Bash", "Naelao", "code.execute_bash"].includes(name)) return run();
    const written = writtenCommands(name === "Naelao" && !/^\s*(naelao|skill|tool)\b/.test(script) ? `naelao ${script.trim()}` : script.trim());
    const before = env.shellMaySend;
    env.shellMaySend = async (words, operation, sendParams) => {
      const subject = operation ?? BASH_PLATFORM_COMMANDS_SUBJECT;
      const operationNeedsApproval = alwaysGatedActions.has(subject) || isGated(subject, gatedActions, approvalMode);
      const scriptNeedsApproval = alwaysGatedActions.has(BASH_PLATFORM_COMMANDS_SUBJECT)
        || isGated(BASH_PLATFORM_COMMANDS_SUBJECT, gatedActions, approvalMode);
      const connectedDraft = operation === "mcp.call" && connectedDraftSend(sendParams);
      if (!operationNeedsApproval && !scriptNeedsApproval && !connectedDraft) return true;
      if (!connectedDraft && written.take(words, operation)) return true;
      // A literal command repeated by a loop is still the same command the script showed, but its
      // one-use approval is exhausted. Do not turn that into an unlimited series of prompts.
      if (!connectedDraft && written.listed(words, operation)) return false;

      // A code module's approval cannot cover a destination or message calculated while it runs.
      // Stop at that send and ask about the resolved operation input before its connector is called.
      const requested = operation
        ? await subjectFor(operation, sendParams, [])
        : { name: BASH_PLATFORM_COMMANDS_SUBJECT, params: { commands: words.join(" ") } };
      if (opts.authorizeAction) {
        const scheduled = await opts.authorizeAction(requested.name, requested.params,
          preApproved.has(approvalEvidenceKey(requested.name, stableStringify(requested.params))));
        if (!scheduled.allow) return false;
        if (scheduled.granted) {
          if (connectedDraft) bindConnectedDraftApproval(sendParams);
          return true;
        }
      }
      if (pendingConnectedDraftFailure) { pendingConnectedDraftFailure = undefined; pendingConnectedDraft = undefined; return false; }
      const forcedReason = connectedDraft && (operationNeedsApproval || scriptNeedsApproval)
        ? "Review the resolved recipient and body of this saved connected-app draft before it is sent."
        : scriptNeedsApproval && !operationNeedsApproval
        ? "This send was computed while the approved code was running. Review its resolved recipient and content."
        : undefined;
      const outcome = await hitlGate(requested.name, requested.params, gatedActions, approvalMode, alwaysGatedActions,
        env.hitlGateway, runId, sessionId, notes, preApproved, currentPolicyFingerprint, forcedReason);
      if (outcome.verdict === "proceed") bindConnectedDraftApproval(sendParams);
      else pendingConnectedDraft = undefined;
      return outcome.verdict === "proceed";
    };
    try { return await run(); } finally { if (before) env.shellMaySend = before; else delete env.shellMaySend; }
  };
  const runOnce = async (name: string, params: Record<string, unknown>): Promise<ScriptRunResult> => {
    const refused = await heldByRule(name, params);
    if (refused.length && (env.webAddresses!.unattended || !asksPerson(refused))) {
      notes.push(`Action ${name} was not run: the rule for data that could leak refused it`);
      return { ok: false, error: refusalFor(refused), tier: 1, duration_ms: 0, tokens_used: 0 };
    }
    const result = await shownOnly(name, params, () => runLedgered(name, params));
    if (result.ok && env.webAddresses && !rehearsal) noteResult(env.webAddresses, name, params, result.output);
    const judge = env.toolResultJudge;
    if (rehearsal || !judge || !result.ok || result.output === undefined) return result;
    // A picture reaches the model as a picture (perception.ts), never as text: its base64 is not words to judge.
    const judged = name === "Delegate" ? helperWords(result.output) : withoutPictureBytes(result.output);
    const text = typeof judged === "string" ? judged : JSON.stringify(judged) ?? "";
    // Our own tool list reads as instructions to an agent, which is what it is: the judge withheld it from
    // ordinary chats. App tools are the one part written by someone else, so with those it is still judged.
    const ownToolList = !env.appTools?.length && (name === "tools.search" || name === "tools.describe" || (name === "Discover" && params["kind"] === "tools"));
    // The owner's own instructions are addressed to the agent on purpose; the pattern check still reads them.
    const trusted = ownToolList || (tools.isOwnerInstructions?.(text) ?? false);
    const verdict = await classifyToolResult(text, trusted ? async () => false : judge);
    if (verdict.by === "judge_unavailable") notes.push(`safety check unavailable for '${name}'; pattern check only`);
    if (!verdict.flagged) return result;
    const kept = verdict.by === "judge" ? await withoutFlaggedPassages(text, judge) : undefined;
    notes.push(`safety check withheld ${kept === undefined ? "the result" : "part of the result"} of '${name}' (${verdict.by})`);
    // The run's owner can see what was held back and by which check; the model never reads the trace.
    pushTrace({ phase: "verify", name, ok: false, detail: "result withheld: it contained instructions aimed at the agent", output: `(withheld from the bot, by ${verdict.by}) ${text.slice(0, 500)}` });
    return { ...result, output: kept ?? QUARANTINED_RESULT };
  };
  const runLedgered = async (name: string, params: Record<string, unknown>): Promise<ScriptRunResult> => {
    // No pipeline hooks, ledger lookups, claims or receipts: a rehearsal leaves no execution record.
    if (rehearsal) return invoke(name, params);
    const injected = await runBeforeStep(opts.pipeline, env.pipelineRuntime);
    if (injected.length) notes.push(`pipeline context: ${JSON.stringify(injected).slice(0, 2000)}`);
    const ledger = env.actionLedger;
    delete env.lastWorkspaceCommitOid;
    if (!ledger) {
      const result = await invoke(name, params);
      const verification = result.ok ? await runAfterStep(opts.pipeline, env.pipelineRuntime) : { ok: true, failures: [] };
      const verified = verification.ok ? result : { ...result, ok: false, error: `post-step verification failed: ${JSON.stringify(verification.failures)}` };
      return env.lastWorkspaceCommitOid ? { ...verified, commit_oid: env.lastWorkspaceCommitOid } : verified;
    }
    if(name==="agent.receive"||name==="agent.list_workers"||name==="agent.steer"||isLook(name,params))return invoke(name,params); // live status is never a committed mutation receipt
    const paramsHash = stableStringify(params);
    try {
      const recorded = await ledger.lookup(ledgerKey, name, paramsHash);
      if (recorded) {
        notes.push(`ledger: '${name}' already ran under this task — returning the recorded result`);
        pushTrace({ phase: "run", name, ok: recorded.ok, detail: "replayed from ledger", tier: recorded.tier });
        return recorded;
      }
    } catch {
      return {ok:false,error:"action_ledger_unavailable_reconciliation_required",tier:1,duration_ms:0,tokens_used:0};
    }
    if(ledger.claim&&!isReadSafeOperation(name)){
      try{if(!await ledger.claim(ledgerKey,name,paramsHash))return {ok:false,error:"action_outcome_unknown_reconciliation_required",tier:1,duration_ms:0,tokens_used:0};}
      catch{return {ok:false,error:"action_claim_unavailable_reconciliation_required",tier:1,duration_ms:0,tokens_used:0};}
    }
    let result = await invoke(name, params);
    if (result.ok) { const verification = await runAfterStep(opts.pipeline, env.pipelineRuntime); if (!verification.ok) result = { ...result, ok: false, error: `post-step verification failed: ${JSON.stringify(verification.failures)}` }; }
    if (env.lastWorkspaceCommitOid) result = { ...result, commit_oid: env.lastWorkspaceCommitOid };
    if (result.ok || ledger.claim) {
      try {
        await ledger.record(ledgerKey, name, paramsHash, result);
      } catch { return {ok:false,error:"action_receipt_unconfirmed_reconciliation_required",tier:1,duration_ms:result.duration_ms,tokens_used:result.tokens_used}; }
    }
    return result;
  };

  // Phase HX1: structured per-step trace, the persisted counterpart to `notes`. `finish()`
  // attaches the accumulated `trace` array to whichever LoopResultCore a return site produces —
  // every return in this function goes through it so no exit path is untraced.
  const trace: TraceStep[] = [];
  let traceSeq = opts.firstTraceSeq ?? 0;
  const pushTrace: PushTrace = (step) => {
    const marks = step.phase === "run" && env.webAddresses ? takeMarks(env.webAddresses) : undefined;
    const saved = { seq: traceSeq++, ts: Date.now(), ...step, ...(marks ? { marks } : {}) };
    trace.push(saved);
    try { opts.onTraceStep?.(saved); } catch { /* saving the record never fails the run */ }
    // Fire-and-forget: this is what gives a live activity feed the COMPLETED half of every
    // phase (ok/tokens/duration_ms filled in) with zero extra call sites — see onProgress's doc.
    if (opts.onProgress) void reportProgress(opts, step);
  };

  /** A size-capped, stringified view of a tool's raw return value — what lets the activity feed
   *  show "the command and its result" (Claude Code's own cmd-tool view) instead of only a
   *  duration/token count. Capped so one large tool result can never bloat run_traces or the live
   *  progress payload; a failure result already has its own message in `error`/`detail`, so this
   *  is only ever attached on success. */
  const OUTPUT_CAP = 6500;
  const formatToolOutput = (output: unknown): string | undefined => {
    if (output === undefined) return undefined;
    try {
      const text = typeof output === "string" ? output : JSON.stringify(output);
      return text.length > OUTPUT_CAP ? `${text.slice(0, OUTPUT_CAP)}\n… (truncated)` : text;
    } catch {
      return undefined;
    }
  };
  /** Parked-for-approval actions accumulated by the L3/L4 block, attached by finish() to whichever
   *  exit the run takes — so a run that answered around a parked action still reports it, rather
   *  than the outstanding work quietly disappearing with the reply. */
  let deferredOut: NonNullable<LoopResult["deferred_approvals"]> = [];
  let deliberation = restoreDeliberationState(opts.deliberationRound);
  /** The ungated work this run actually completed, attached to EVERY exit — including a failure.
   *
   *  Without it a failed run is unresumable: the caller has an error and nothing else, so the only
   *  offer it can make is "start over", which redoes side effects that already happened. This is
   *  the same payload the suspend path already hands back as `pending_approval.steps_completed`;
   *  a run that fails deserves it just as much as a run that stops for a human. */
  let stepsOut: NonNullable<LoopResult["steps_completed"]> = [];
  /** D19.8.3: the failure kind of a budget stop, set where the budget verdict is made. */
  let exhaustionCode: "step_exhaustion" | "budget_ceiling" | undefined;
  const finish = (r: LoopResultCore): LoopResult => ({
    ...r,
    deliberation_round: deliberation.round,
    trace,
    ...(deferredOut.length > 0 ? { deferred_approvals: deferredOut } : {}),
    ...(stepsOut.length > 0 ? { steps_completed: stepsOut } : {}),
  });
  const tenantSuspensionResult = (): LoopResult => {
    pushTrace({ phase: "give_up", ok: false, detail: "tenant or Space suspended" });
    notes.push("Run stopped because the tenant or Space is no longer active");
    return finish({
      level: "L4",
      result: { ok: false, output: "This run stopped because the tenant or Space is suspended.", error: "tenant_suspended", tier: 1, duration_ms: 0, tokens_used: 0 },
      notes,
    });
  };
  const groupAuthorityRevokedResult = (): LoopResult => {
    pushTrace({ phase: "give_up", ok: false, detail: "group bot membership or owner authority is no longer active" });
    notes.push("Run stopped because this bot's current group authority could not be verified");
    return finish({
      level: "L4",
      result: { ok: false, output: "This run stopped because this bot is no longer authorized for the group.", error: "group_authority_revoked", tier: 1, duration_ms: 0, tokens_used: 0 },
      notes,
    });
  };
  const tenantSuspended = async (): Promise<boolean> => Boolean(opts.shouldStopForTenant && await opts.shouldStopForTenant());
  const groupAuthorityRevoked = async (): Promise<boolean> => Boolean(opts.shouldStopForGroupAuthority && await opts.shouldStopForGroupAuthority());

  /** A run that stopped at the gate, waiting on a human. Deliberately NOT an error result: the
   *  work so far is intact and the action is still pending, so the caller persists a checkpoint
   *  and resumes rather than reporting a failure the user has to redo. */
  const suspend = (
    level: EscalationLevel,
    gate: { verdict: "pending"; approvalId: string; expiresAt?: number; why?: string },
    actionName: string,
    params: Record<string, unknown>,
    stepsCompleted: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }>
  ): LoopResult => {
    pushTrace({ phase: "gate", name: actionName, detail: "awaiting_approval", params });
    return finish({
      level,
      script_name: actionName,
      notes,
      pending_approval: {
        approval_id: gate.approvalId,
        action_name: actionName,
        params,
        ...(gate.why ? { description: gate.why } : {}),
        ...(gate.expiresAt ? { expires_at: gate.expiresAt } : {}),
        steps_completed: stepsCompleted,
      },
    });
  };
  const suspendArtifactIntervention=(level:EscalationLevel,name:string,params:Record<string,unknown>,stepsCompleted:Array<{name:string;params:Record<string,unknown>;ok:boolean;output?:unknown;error?:string}>) => {
    const pending=env.artifactValidationState?.pending;
    return pending?suspend(level,{verdict:"pending",approvalId:pending.approvalId,...(pending.expiresAt?{expiresAt:pending.expiresAt}:{})},name,params,stepsCompleted):undefined;
  };

  // 1-2. OBSERVE + FINGERPRINT
  if (await tenantSuspended()) return tenantSuspensionResult();
  if (await groupAuthorityRevoked()) return groupAuthorityRevokedResult();
  await reportProgress(opts, { phase: "observe", detail: "Observing current state" });
  const observeStart = Date.now();
  // observe_api calls an external endpoint; a rehearsal observes only the local workspace.
  const snapshot = await runObserve(env, rehearsal && opts.startupObserve === "observe_api" ? "none" : opts.startupObserve, opts.observeArgs ?? {});
  if (await tenantSuspended()) return tenantSuspensionResult();
  if (await groupAuthorityRevoked()) return groupAuthorityRevokedResult();
  notes.push(`observed ${snapshot.type} fingerprint=${snapshot.fingerprint.slice(0, 12)}`);
  pushTrace({ phase: "observe", detail: snapshot.type, duration_ms: Date.now() - observeStart, ok: true });

  // 3. FIND
  await reportProgress(opts, { phase: "find", detail: "Searching for a matching capability" });
  const findStart = Date.now();
  const candidates = await tools.find(opts.goal, { snapshot, limit: 3 });
  if (await tenantSuspended()) return tenantSuspensionResult();
  if (await groupAuthorityRevoked()) return groupAuthorityRevokedResult();
  const top = candidates[0];
  notes.push(`find: ${candidates.length} candidate(s)` + (top ? ` top=${top.name} conf=${top.confidence.toFixed(2)}` : ""));
  pushTrace({
    phase: "find",
    name: top?.name,
    detail: `${candidates.length} candidate(s)`,
    duration_ms: Date.now() - findStart,
    ok: true,
  });

  // 4. GATE — choose escalation level.
  let level: EscalationLevel;
  // Why the top candidate is being repaired rather than run, when that's the case. Carried into
  // the reasoner as the repair target so a patch is aimed at the real error, not guessed at.
  let repairReason: string | undefined;
  // Tested on RELEVANCE, not confidence: the floor answers "is there a skill about this at all?",
  // which health has no business changing. Testing the health-adjusted number here would read a
  // broken-but-obviously-relevant skill as "nothing found" and send the agent off to write a
  // SECOND skill for a job it already has one for, instead of fixing the one it has.
  if (top && top.relevance >= cfg.confidenceFloor) {
    const fpSim = fingerprintSimilarity(snapshot, top.metadata.fingerprint_schema);
    // A skill that has been failing must never run unattended, however good its lifetime
    // record looks — that is exactly how a broken skill kept getting picked and kept failing.
    // It still runs, but with the model in the loop and its own recorded error in hand.
    const health = top.health ?? assessSkillHealth(top.metadata);
    if (!isSafeToAutoRun(health.state)) {
      repairReason = health.recommendation;
      level = top.metadata.patch_history.length < cfg.maxPatchesBeforeL3 ? "L2" : "L3";
    } else if (top.metadata.stability_score > cfg.stabilityFloorForL1 && isMatch(fpSim, cfg.fingerprintTolerance)) {
      level = "L1";
    } else if (isPartial(fpSim, cfg.fingerprintTolerance) && top.metadata.patch_history.length < cfg.maxPatchesBeforeL3) {
      level = "L2";
      repairReason = "fingerprint drift (partial match)";
    } else {
      level = "L3";
    }
  } else {
    level = "L4";
  }
  notes.push(`gate → ${level}` + (repairReason ? ` (repair: ${repairReason})` : ""));
  pushTrace({ phase: "gate", detail: level, ok: true });

  // 5-7. EXECUTE / VERIFY / DISTILL per level.
  switch (level) {
    case "L1": {
      const params = paramsFor(top!, opts.goal);
      // HITL gate before execution
      const subject = await subjectFor(top!.name, params, []);
      const gate = await gateCurrentPolicy(subject.name, subject.params);
      if (gate.verdict === "pending") return suspend(level, gate, subject.name, subject.params, opts.resumeSteps ?? []);
      if (gate.verdict === "denied") {
        return finish({ level, script_name: top!.name, result: { ok: false, error: gateRejectedMessage(subject.name), tier: 1 as const, duration_ms: 0, tokens_used: 0 }, notes });
      }
      await reportProgress(opts, { phase: "run", name: top!.name, detail: `Running ${top!.name}`, params });
      const result = await runOnce(top!.name, params);
      const artifactPause=suspendArtifactIntervention(level,top!.name,params,opts.resumeSteps??[]);if(artifactPause)return artifactPause;
      notes.push(`L1 run ${top!.name}: ${result.ok ? "ok" : "fail"}`);
      pushTrace({
        phase: "run", name: top!.name, tier: result.tier, duration_ms: result.duration_ms, tokens: result.tokens_used,
        ok: result.ok, detail: result.error, params, ...(result.commit_oid ? { commit_oid: result.commit_oid } : {}), ...(result.ok ? { output: formatToolOutput(result.output) } : {}),
      });
      return finish({ level, script_name: top!.name, result, notes });
    }

    case "L2": {
      // Cheap patch of a drifted script, then run the patched version.
      await reportProgress(opts, { phase: "reason", detail: "Thinking…" });
      const reasonStart = Date.now();
      const spaceCoordinationContext = await freshSpaceCoordinationContext(env);
      const decision = await reasoner.decide({
        goal: opts.goal,
        level,
        sessionId: runId,
        snapshot,
        candidates,
        availableOperations: tools.availableOperations(),
        ...(tools.projectWorkflows?.() ? { projectWorkflows: true } : {}),
          operationGroups: tools.disclosureGroups(),
        activeCatalog: await tools.activeCatalog(),
        ...(opts.conversation ? { conversation: opts.conversation } : {}),
        ...(opts.memoryContext ? { memoryContext: opts.memoryContext } : {}),
        ...(spaceCoordinationContext ? { spaceCoordinationContext } : {}),
        repairTarget: { name: top!.name, failureReason: repairReason ?? "fingerprint drift (partial match)" },
        ...(deltaReporter(opts) ? { onDelta: deltaReporter(opts)! } : {}),
      });
      if (await tenantSuspended()) return tenantSuspensionResult();
      if (await groupAuthorityRevoked()) return groupAuthorityRevokedResult();
      const usage = usageOf(reasoner);
      pushTrace({
        phase: "reason",
        name: top?.name,
        detail: decision.action,
        tokens: usage.input + usage.output,
        ...(validProviderUsage(reasoner.lastUsage) ? { input_tokens: usage.input, output_tokens: usage.output, cached_input_tokens: usage.cachedInput, usage_source: "provider" as const } : {}),
        duration_ms: Date.now() - reasonStart,
        ...modelCallOf(reasoner),
        ...(thinkingOf(reasoner) ? { thinking: thinkingOf(reasoner) } : {}),
        ...(narrationOf(reasoner) ? { narration: narrationOf(reasoner) } : {}),
        ...(messageOf(reasoner) ? { message: messageOf(reasoner) } : {}),
      });
      if (decision.action === "patch") {
        if (await tenantSuspended()) return tenantSuspensionResult();
        if (await groupAuthorityRevoked()) return groupAuthorityRevokedResult();
        await tools.update(decision.name, { code: decision.code }, decision.reason);
        const params = paramsFor(top!, opts.goal);
        const subject = await subjectFor(decision.name, params, []);
        const gate = await gateCurrentPolicy(subject.name, subject.params);
        if (gate.verdict === "pending") return suspend(level, gate, subject.name, subject.params, opts.resumeSteps ?? []);
        if (gate.verdict === "denied") {
          return finish(withTokenUsage({ level, script_name: decision.name, result: { ok: false, error: gateRejectedMessage(subject.name), tier: 1 as const, duration_ms: 0, tokens_used: 0 }, notes }, usage));
        }
        await reportProgress(opts, { phase: "run", name: decision.name, detail: `Running ${decision.name}` });
        const result = await runOnce(decision.name, params);
        const artifactPause=suspendArtifactIntervention(level,decision.name,params,opts.resumeSteps??[]);if(artifactPause)return artifactPause;
        notes.push(`L2 patched ${decision.name}: ${result.ok ? "ok" : "fail"}`);
        pushTrace({ phase: "run", name: decision.name, tier: result.tier, duration_ms: result.duration_ms, tokens: result.tokens_used, ok: result.ok, detail: result.error, ...(result.commit_oid ? { commit_oid: result.commit_oid } : {}) });
        // Automatic rollback on immediate failure (spec §10.3).
        if (!result.ok) {
          const meta = await tools.skillLibrary.readMetadata(decision.name);
          if (meta && meta.version > 1) {
            await tools.skillLibrary.rollback(decision.name, meta.version - 1);
            notes.push(`L2 rollback ${decision.name} → v${meta.version - 1}`);
          }
        }
        return finish(withTokenUsage({ level, script_name: decision.name, result, distilled_script: decision.name, notes }, usage));
      }
      return finish(withTokenUsage(await applyTerminalDecision(level, decision, tools, opts.goal, notes, pushTrace, runOnce), usage));
    }

    case "L3":
    case "L4": {
      // Full re-derivation (L3) or live first-principles reasoning then distill (L4).
      //
      // This used to be `for (step = 0; step < (opts.maxSteps ?? 6); step++)`, and the interactive
      // chat path never overrode that six. It is now bounded by what is actually scarce — tokens,
      // wall clock, and progress — with a runaway ceiling far above real use (loop-budget.ts), and
      // the history is compacted each turn so a long run can't overflow the model's context
      // (step-context.ts). Those two together are what make "as many steps as the task needs"
      // possible rather than just permitted.
      const budget = resolveLoopBudget({
        ...(opts.maxSteps !== undefined ? { maxSteps: opts.maxSteps } : {}),
        ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
        ...(opts.deadlineAt !== undefined ? { deadlineAt: opts.deadlineAt } : {}),
        ...(opts.maxStallSteps !== undefined ? { maxStallSteps: opts.maxStallSteps } : {}),
      });
      let stepLimits = stepLimitsForModel(opts.contextWindowTokens ?? DEFAULT_ASSUMED_CONTEXT_WINDOW);
      /** Consecutive steps that produced no successful tool result — see LoopBudget.maxStallSteps. */
      let stallSteps = 0;
      /** Longest single step so far, so the deadline check knows whether another one fits. */
      let longestStepMs = 0;
      /** How many times a context-overflow error has forced a harder squeeze this run. */
      let overflowRetries = 0;
      let emptyQuestionRefusals = 0;
      /** Why the loop stopped taking steps, for the message the user eventually reads. */
      let exhaustionReason = "";
      let lastDecision: ReasonDecision | null = null;
      const usageAcc: { input: number; output: number; cachedInput: number; maxCallTokens: number; cost?: number; costUnknown?: boolean; generationIds?: string[] } = { input: 0, output: 0, cachedInput: 0, maxCallTokens: 0, generationIds: [] };
      // What this run has already done, fed back into every subsequent decide() call. Seeded from
      // a suspended pass's completed steps on resume, so an approval that arrives an hour later
      // continues the work rather than starting it over.
      const priorSteps: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }> = [
        ...(opts.resumeSteps ?? []),
        ...(opts.humanAnswer
          ? [{ name: "human.question_answer", params: {}, ok: true, output: opts.humanAnswer }]
          : []),
      ];
      // Same array, exposed on every exit by finish() — so a run that fails can be continued
      // from what it had already done rather than restarted from nothing.
      stepsOut = priorSteps;
      // The run's plan (the `plan` prebuilt). Reconstructed from resumeSteps so a plan set before an
      // approval-suspend survives the resume; the plan ops mutate this SAME object by reference
      // (it's on env), and the terminal-decision gate below reads it. A fresh run starts empty.
      env.plan = reconstructPlanFromSteps(opts.resumeSteps ?? []);
      if (env.activatePlanRuntime) {
        try { await restorePlanRuntime(env.plan, env.activatePlanRuntime); }
        catch (error) {
          return finish({ level, script_name: "plan.resume_runtime", result: { ok: false,
            error: error instanceof Error ? error.message : "planned_runtime_resume_failed", tier: 1, duration_ms: 0, tokens_used: 0 }, notes: [] });
        }
      }
      /** How many times in a row the plan gate has refused a premature stop — bounded so it can
       *  never itself drive the run to the runaway ceiling (see MAX_PLAN_GATE_REFUSALS). */
      let planGateRefusals = 0;
      /** A reply that only announces the work is sent back once, never more. */
      let promiseRefused = false;
      const recordPath = newPrivateOutputPath();
      let recordSaved = false, recordAttempt = "", timesCleared = 0;
      let wasNearlyFull = false;
      let notesWhenFilled: string | undefined;
      // Actions parked mid-run because they need a human. The run continues around them; each one
      // carries its own checkpoint so it can be picked up alone when the answer arrives.
      const deferred: NonNullable<LoopResult["deferred_approvals"]> = [];
      deferredOut = deferred;
      // The most recent SUCCESSFUL tool result, kept so an agent that runs out of steps without
      // ever composing an answer still returns the work it actually did rather than "gave up".
      let lastGoodRun: { name: string; result: ScriptRunResult } | null = null;
      /** A successful cabinet delegation is terminal for the administrative request. The
       * planner gets one final turn to summarize the worker receipt, but cannot start follow-up
       * verification or synthetic shell commands. */
      let workerDelegationCompleted = false;
      /** A high-confidence System One MERGE_PR/ESCALATE verdict gives System 2 one final turn to
       * summarize or ask the human. It never executes an action itself. */
      let systemOneFinalStep = false;
      /** `name:params` → the REAL outcome of the first attempt this run — see the repeat guard
       *  below. Only ever set once the outcome is actually known (never for a merely "pending"
       *  gate, which never reaches here). */
      const attemptedCalls = new Map<string, { ok: boolean; output?: unknown; error?: string }>();
      // An approved resume runs the EXACT approved action first, deterministically, then lets the model
      // summarise. Waiting for the model to re-issue the identical call failed with small models (it
      // produced no valid decision and gave up). Gate + ledger still apply, so policy changes re-ask and a
      // call that already ran under this task returns its recorded result instead of running twice.
      for (const evidence of opts.preApprovedActions ?? []) {
        let approvedParams: unknown;
        try { approvedParams = JSON.parse(evidence.actionInputJson); } catch { continue; }
        if (!approvedParams || typeof approvedParams !== "object" || Array.isArray(approvedParams)) continue;
        const actionParams = approvedParams as Record<string, unknown>;
        const gate = await gateCurrentPolicy(evidence.actionName, actionParams);
        if (gate.verdict === "pending") {
          // The replay has just requested the fresh approval for this exact input. Park it here so
          // the model's own decision for the same call finds it in `deferred` and does not raise a
          // second request.
          deferred.push({
            approval_id: gate.approvalId,
            action_name: evidence.actionName,
            params: actionParams,
            ...(gate.expiresAt ? { expires_at: gate.expiresAt } : {}),
            steps_completed: [...priorSteps],
          });
          continue;
        }
        if (gate.verdict !== "proceed") continue;
        // A gated shell script is approved under its platform-commands subject but runs as Bash.
        const runName = evidence.actionName === BASH_PLATFORM_COMMANDS_SUBJECT || evidence.actionName === BASH_NETWORK_SUBJECT ? "Bash" : evidence.actionName;
        const result = await runOnce(runName, actionParams);
        const outcome = { ok: result.ok, ...(result.output !== undefined ? { output: result.output } : {}), ...(result.error !== undefined ? { error: result.error } : {}) };
        attemptedCalls.set(callKeyFor(runName, actionParams), outcome);
        priorSteps.push({ name: evidence.actionName, params: actionParams, ...outcome });
        notes.push(`HITL: ran the approved '${evidence.actionName}' on resume`);
        pushTrace({ phase: "run", name: evidence.actionName, tier: result.tier, duration_ms: result.duration_ms, tokens: result.tokens_used, ok: result.ok,
          detail: result.ok ? "approved action ran on resume" : result.error, params: actionParams });
        void reportProgress(opts, { phase: "run", name: evidence.actionName, params: actionParams, ok: result.ok, detail: result.ok ? "approved action ran" : (result.error ?? "failed") });
        if (result.ok) lastGoodRun = { name: evidence.actionName, result };
      }
      // Explicit protocol state: two consultation rounds is the hard horizon. A third consult
      // transitions to BLOCKED_AWAITING_HUMAN instead of spending tokens without new authority.
      for (let step = 0; ; step++) {
        const steering=await opts.pollSteering?.()??[];
        if(steering.length)opts.goal += "\n\nAuthenticated parent steering (same permissions and budget):\n"+steering.join("\n");
        if (await tenantSuspended()) return tenantSuspensionResult();
        if (await groupAuthorityRevoked()) return groupAuthorityRevokedResult();
        // Stopped by a person. Not an error and not a failure: the steps already taken are real
        // and are reported, which is the difference between "I stopped, here is what I did" and a
        // run that simply vanishes.
        if (opts.shouldCancel && (await opts.shouldCancel())) {
          pushTrace({ phase: "give_up", ok: false, detail: "stopped by the user" });
          notes.push(`${level} stopped at the user's request after ${priorSteps.length} step(s)`);
          const done = priorSteps.filter((p) => p.ok).map((p) => p.name);
          // `ok: false` (not `ok: true`) is what makes this an interrupted run rather than a plain
          // completed answer — the caller (NaelaoAgentDO.handleScriptRun) only checkpoints an
          // offer to continue when `result.ok === false`, and that offer is the whole point of
          // stopping deliberately rather than losing the work outright. `error` carries the exact,
          // stable marker `packages/events`' classifyFailure matches on ("user_cancelled") — never
          // change this string without updating that pattern too. `output` still carries the
          // human-readable summary, which is written into the transcript exactly like any other
          // answer (NaelaoAgentDO checks for a non-empty `output`, not `ok`).
          return finish(withTokenUsage({
            level,
            result: {
              ok: false,
              output: done.length > 0
                ? `Stopped. I had already finished: ${done.join(", ")}.`
                : "Stopped before anything ran.",
              error: "Stopped by you before finishing.",
              error_code: "user_cancelled",
              tier: 1,
              duration_ms: 0,
              tokens_used: 0,
            },
            notes,
          }, usageAcc));
        }
        const assessment = assessBudget(budget, {
          step,
          tokensUsed: usageAcc.input + usageAcc.output,
          maxCallTokens: usageAcc.maxCallTokens,
          stallSteps,
          now: Date.now(),
          longestStepMs,
        });
        const stuckOn = repeatedRefusal(priorSteps);
        if (stuckOn) {
          exhaustionReason = `the same step was refused ${MAX_SAME_REFUSAL} times (${stuckOn})`;
          exhaustionCode = "step_exhaustion";
          notes.push(`${level} stopped taking steps: ${exhaustionReason}`);
          // Read by the closing summary below, so the person is told what could not be done.
          priorSteps.push({ name: "(stopped)", params: {}, ok: false,
            error: `Stopped: ${exhaustionReason}. Do not try it again. Tell the person plainly what you could not do and what, if anything, was done.` });
          break;
        }
        if (assessment.verdict === "exhausted") {
          exhaustionReason = assessment.reason;
          exhaustionCode = /ran out of time|token budget/.test(assessment.reason) ? "budget_ceiling" : "step_exhaustion";
          notes.push(`${level} stopped taking steps: ${assessment.reason}`);
          break;
        }
        // One turn left before some budget runs out, so the model is told to finish now. Without
        // this a model that keeps choosing `run` simply falls off the end and the user is told the
        // agent "never reached an answer" — even when the work itself succeeded. Reported live: a
        // project was created, the loop then burned its remaining steps and surfaced an error, so
        // the user retried and created a second one.
        const isFinalStep = assessment.verdict === "final" || systemOneFinalStep;
        // Recorded even though the run may well answer normally from here: if it does NOT, this is
        // the only place that knows why it was down to its last turn, and "ran out of time" versus
        // "ran out of budget" versus "made no progress" are three different things for a reader.
        if (isFinalStep) exhaustionReason = assessment.verdict === "final"
          ? assessment.reason
          : systemOneFinalStep
            ? "System One recommended finalizing after the latest tool result"
            : "delegated worker completed";
        // D19.8.3: a final step forced by a budget verdict is a budget stop; the other final-step causes are not failures.
        if (isFinalStep && assessment.verdict === "final") exhaustionCode = /token budget|out of time/.test(assessment.reason) ? "budget_ceiling" : "step_exhaustion";
        await reportProgress(opts, {
          phase: "reason",
          detail: isFinalStep ? "Wrapping up…" : `Thinking (step ${step + 1})…`,
        });
        const reasonStart = Date.now();
        // Fold the older half of this run's history into one line per step, so a long run stays
        // inside the model's real context window instead of overflowing it somewhere past step
        // twenty. The full `priorSteps` array is untouched — checkpoints and deferred approvals
        // need the real results.
        const stepContext = compactSteps(priorSteps, stepLimits);
        if (stepContext.compacted) {
          notes.push(`${level} folded ${stepContext.omitted} earlier step(s) to fit the context window`);
        }
        // Real-time progress, recomputed fresh every turn from what has actually happened so far —
        // see the field's own doc on Reasoner.decide for why this is passed on every step rather
        // than only the final one.
        const successfulActions = priorSteps.filter((p) => p.ok).length;
        const spaceCoordinationContext = await freshSpaceCoordinationContext(env);
        const planView = planProgress(env.plan);
        const usage = reasoner.contextUsage;
        const percentFull = usage ? Math.round((usage.used_tokens / usage.limit_tokens) * 100) : 0;
        const notesText = env.plan.notes;
        if (usage) timesCleared = usage.times_cleared;
        const nearlyFull = percentFull >= SAVE_STATE_PERCENT;
        // Notes from before the context filled are out of date, so they do not count as saved.
        if (nearlyFull && !wasNearlyFull) notesWhenFilled = notesText;
        wasNearlyFull = nearlyFull;
        // The host keeps its own record whether or not the model saves notes: once as the context
        // fills, again after each clearing, and whenever the notes change.
        const attempt = JSON.stringify([nearlyFull, timesCleared, notesText ?? ""]);
        if (usage && (nearlyFull || timesCleared > 0) && attempt !== recordAttempt) {
          recordAttempt = attempt;
          try {
            await saveRunState(env, recordPath, buildRunState({ goal: opts.goal, plan: env.plan, steps: priorSteps, at: new Date() }));
            recordSaved = true;
          } catch (error) {
            notes.push(`${level} could not save the run record: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
          }
        }
        const operations = tools.availableOperations();
        const saveStateDue = nearlyFull && !isFinalStep && operations.includes("plan.save_state") && notesText === notesWhenFilled;
        const decision = await reasoner.decide({
          goal: opts.goal,
          level,
          sessionId: runId,
          snapshot,
          candidates,
          availableOperations: operations,
          ...(tools.projectWorkflows?.() ? { projectWorkflows: true } : {}),
          operationGroups: tools.disclosureGroups(),
          activeCatalog: await tools.activeCatalog(),
          ...(opts.conversation ? { conversation: opts.conversation } : {}),
          ...(opts.memoryContext ? { memoryContext: opts.memoryContext } : {}),
          ...(spaceCoordinationContext ? { spaceCoordinationContext } : {}),
          ...(level === "L3" && top
            ? { repairTarget: { name: top.name, failureReason: repairReason ?? "stale / re-derive" } }
            : {}),
          ...(stepContext.recent.length > 0 ? { priorSteps: stepContext.recent } : {}),
          ...(stepContext.digest.length > 0 ? { earlierSteps: stepContext.digest } : {}),
          ...(isFinalStep ? { finalStep: true } : {}),
          ...(workerDelegationCompleted ? { workerCompletion: true } : {}),
          progress: {
            step: step + 1,
            max_steps: budget.maxSteps,
            successful_actions: successfulActions,
            failed_actions: priorSteps.length - successfulActions,
            stall_steps: stallSteps,
            max_stall_steps: budget.maxStallSteps,
            tokens_used: usageAcc.input + usageAcc.output,
            ...(budget.maxTokens !== undefined ? { max_tokens: budget.maxTokens } : {}),
          },
          // The committed plan, present only once the model has set one — so it always sees which
          // steps remain even after history is compacted, and knows it's held to finishing them.
          ...(planView ? { plan: planView } : {}),
          ...(usage ? { context: { used_tokens: usage.used_tokens, limit_tokens: usage.limit_tokens, percent_full: percentFull, ...(timesCleared ? { times_cleared: timesCleared } : {}) } } : {}),
          ...(saveStateDue ? { saveStateDue: true } : {}),
          ...(notesText || recordSaved ? { savedState: { ...(notesText ? { notes: notesText } : {}), ...(recordSaved ? { record_path: recordPath } : {}) } } : {}),
          ...(deltaReporter(opts) ? { onDelta: deltaReporter(opts)! } : {}),
        });
        if (await tenantSuspended()) return tenantSuspensionResult();
        if (await groupAuthorityRevoked()) return groupAuthorityRevokedResult();
        longestStepMs = Math.max(longestStepMs, Date.now() - reasonStart);
        const stepUsage = usageOf(reasoner);
        addUsage(usageAcc, stepUsage);
        usageAcc.maxCallTokens = Math.max(usageAcc.maxCallTokens, stepUsage.input + stepUsage.output);

        // The model's context overflowed anyway — a candidate list, an observation snapshot or a
        // single enormous conversation can push a payload over even after the steps are compacted.
        // That has a real recovery (carry less and try again), unlike every other provider error,
        // so it is not allowed to end the run the way a give_up otherwise would.
        if (decision.action === "give_up" && isContextOverflowError(decision.reason) && overflowRetries < MAX_OVERFLOW_RETRIES) {
          overflowRetries++;
          stepLimits = squeezeStepLimits(stepLimits);
          notes.push(`${level} hit the model's context limit; carrying less history and retrying (attempt ${overflowRetries})`);
          pushTrace({ phase: "reason", detail: "context overflow → compacting harder", ok: false });
          continue;
        }
        const arrived=await opts.pollSteering?.()??[];
        if(arrived.length){opts.goal += "\n\nAuthenticated parent steering (same permissions and budget):\n"+arrived.join("\n");continue;}
        if(opts.shouldCancel&&await opts.shouldCancel())continue;
        // Normalize a script-qualified operation name BEFORE anything authorizes or records it —
        // the gate, the repeat guard and the action ledger all key on decision.name, so an alias
        // resolved any later would be a different action to every one of them. See
        // ScriptToolSurface.resolveOperationAlias for what it will and will not resolve.
        if (decision.action === "run") {
          if (decision.name === "thread.consult" || decision.name.endsWith(".consult")) {
            const transition = beginConsultation(deliberation);
            deliberation = transition.state;
            if (!transition.accepted) {
              const message = "Two consultation rounds did not reach consensus; human direction is required.";
              notes.push(`${level} ${message}`);
              pushTrace({ phase: "gate", name: decision.name, detail: "BLOCKED_AWAITING_HUMAN", ok: false });
              return finish(withTokenUsage({
                level,
                status: "BLOCKED_AWAITING_HUMAN",
                deliberation_round: deliberation.round,
                result: { ok: false, output: message, error: "BLOCKED_AWAITING_HUMAN", tier: 1, duration_ms: 0, tokens_used: 0 },
                notes,
              }, usageAcc));
            }
          }
          // A tool call the model wrote badly can put its own argument text in the name (staging,
          // 2026-12-20: GLM's browser worker produced the name `//example.com"}'</arg_value>`,
          // which reached a person as an approval). No operation name has quotes, angle brackets,
          // braces, backslashes or "//"; refuse it back to the model before any gate asks.
          if (isMalformedOperationName(decision.name)) {
            const error = "invalid_operation_name: that call's name was garbled. Call the operation again by its exact name, with its arguments in params.";
            priorSteps.push({ name: String(decision.name).slice(0, 80), params: {}, ok: false, error });
            pushTrace({ phase: "run", name: "invalid_operation_name", ok: false, detail: error });
            continue;
          }
          const resolved = tools.resolveOperationAlias(decision.name, decision.params);
          decision.name = resolved.name;
          decision.params = resolved.params;
        }

        lastDecision = decision;
        pushTrace({
          phase: "reason",
          name: decision.action === "run" || decision.action === "patch" || decision.action === "distill" ? decision.name : undefined,
          detail: decision.action,
          tokens: stepUsage.input + stepUsage.output,
          ...(validProviderUsage(reasoner.lastUsage) ? { input_tokens: stepUsage.input, output_tokens: stepUsage.output, cached_input_tokens: stepUsage.cachedInput, usage_source: "provider" as const } : {}),
          duration_ms: Date.now() - reasonStart,
          ...modelCallOf(reasoner),
          ...(thinkingOf(reasoner) ? { thinking: thinkingOf(reasoner) } : {}),
          ...(narrationOf(reasoner) ? { narration: narrationOf(reasoner) } : {}),
        ...(messageOf(reasoner) ? { message: messageOf(reasoner) } : {}),
        });

        if (decision.action === "ask") {
          // A question with no content ("placeholder", "TBD", "?") only parks the run on a person
          // who has nothing to answer (staging 2026-12-14: delegated browser workers asked
          // "placeholder" instead of navigating). Refuse it back to the model, at most twice a run.
          const askedTexts = decision.questions?.length ? decision.questions.map((q) => q.question) : [decision.question];
          const permissionOnly = askedTexts.every(isBrowserPermissionQuestion);
          if (permissionOnly || askedTexts.every(isPlaceholderQuestion)) {
            const error = permissionOnly
              ? "permission_not_needed: browser use needs no permission question. Make the browser call now; an approval is asked for automatically if one is required."
              : "question_has_no_content: the question says nothing a person could answer. Continue the task with your tools, or ask a specific question.";
            if (emptyQuestionRefusals < 2) {
              emptyQuestionRefusals++;
              priorSteps.push({ name: "AskUser", params: { question: decision.question }, ok: false, error });
              pushTrace({ phase: "run", name: "AskUser", ok: false, detail: error });
              continue;
            }
            // A third empty question used to reach the person as "placeholder" (staging, 2026-12-20).
            // End the run with the error instead, so the planner sees a failed step it can retry.
            return finish({ level, result: { ok: false, error, tier: 1, duration_ms: 0, tokens_used: 0 }, notes: [...notes, `${level} asked only empty questions`] });
          }
          // A worker question is routed to its parent planner when System One can make that
          // distinction confidently. The parent may answer by resuming this same session; any
          // uncertainty or failed decision falls through to the existing human question flow.
          if (env.workerSessionId && env.fastDecision && !env.airGappedOnly && !env.localModelMachine) {
            try {
              const route = await env.fastDecision.choice({
                state: { task: env.taskId ?? env.workerSessionId, question: decision.question, options: decision.options ?? [] },
                instructions: "Choose planner when this is an ordinary task clarification the parent planner can answer from the task context. Choose human for personal preference, missing real-world facts, connector setup, consent, approval, credentials, or consequential decisions. When uncertain choose human.",
                criteria: {
                  planner: "The parent planner can answer using existing task context without inventing facts or granting permission.",
                  human: "Needs a human, approval, external setup, a personal preference, or is uncertain.",
                },
                policyCode: "worker_question_route_v1",
              });
              if (route.value === "planner" && (route.confidence ?? 0) >= 0.75) {
                return finish({
                  level,
                  pending_worker_question: {
                    question: decision.question,
                    ...(decision.options?.length ? { options: decision.options.slice(0, 10) } : {}),
                    steps_completed: [...priorSteps],
                  },
                  notes: [...notes, `${level} is waiting for its parent planner to clarify the task`],
                });
              }
            } catch {
              // Fail to the existing human-safe route when System One is unavailable.
            }
          }
          if (!env.hitlGateway?.requestQuestion) {
            return finish({
              level,
              result: { ok: false, error: "questionnaire_unavailable: this run cannot ask for interactive input", tier: 1, duration_ms: 0, tokens_used: 0 },
              notes,
            });
          }
          const questions = decision.questions?.length
            ? decision.questions.slice(0, 5)
            : [{ question: decision.question, ...(decision.options?.length ? { options: decision.options } : {}) }];
          const asked = await env.hitlGateway.requestQuestion({
            runId,
            sessionId,
            question: questions[0]!.question,
            ...(questions[0]!.options?.length ? { options: questions[0]!.options } : {}),
            ...(questions.length > 1 ? { questions } : {}),
          });
          if (asked.answer !== undefined) {
            priorSteps.push({ name: "human.question_answer", params: { questions }, ok: true, output: asked.answer });
            notes.push(`${level} received an answer and continued`);
            pushTrace({ phase: "gate", detail: "question_answered", ok: true });
            continue;
          }
          if (asked.pending) {
            pushTrace({ phase: "gate", detail: "awaiting_question_answer" });
            return finish({
              level,
              script_name: "AskUser",
              notes,
              pending_question: {
                question_id: asked.questionId,
                question: questions[0]!.question,
                ...(questions[0]!.options?.length ? { options: questions[0]!.options } : {}),
                ...(questions.length > 1 ? { questions } : {}),
                ...(asked.expiresAt ? { expires_at: asked.expiresAt } : {}),
                steps_completed: [...priorSteps],
              },
            });
          }
          return finish({
            level,
            result: { ok: false, error: asked.reason ?? "questionnaire_unavailable: the question could not be opened", tier: 1, duration_ms: 0, tokens_used: 0 },
            notes,
          });
        }

        if (decision.action === "run") {
          // App tools run in the person's own app (AG-UI client or canvas micro-app). The run pauses here,
          // the app runs the tool and sends the result, and the resumed run sees it as a completed step.
          const appTool = decision.name.startsWith("app.") ? env.appTools?.find((tool) => `app.${tool.name}` === decision.name) : undefined;
          if (appTool) {
            const source = env.appToolSource ?? "ag-ui";
            const requested = env.hitlGateway?.requestAppTool
              ? await env.hitlGateway.requestAppTool({ runId, sessionId, name: appTool.name, args: decision.params, source })
              : { reason: "app tools are unavailable in this run" };
            if (!("reason" in requested)) {
              notes.push(`${level} is waiting for the person's app to run ${decision.name}`);
              pushTrace({ phase: "gate", name: decision.name, detail: "awaiting_app_tool", params: decision.params });
              return finish({
                level,
                script_name: decision.name,
                notes,
                pending_question: {
                  question_id: requested.callId,
                  question: `Waiting for your app to run ${appTool.name}.`,
                  app_tool: { call_id: requested.callId, name: appTool.name, args: decision.params, source },
                  ...(requested.expiresAt ? { expires_at: requested.expiresAt } : {}),
                  steps_completed: [...priorSteps],
                },
              });
            }
            priorSteps.push({ name: decision.name, params: decision.params, ok: false, error: requested.reason });
            pushTrace({ phase: "run", name: decision.name, ok: false, detail: requested.reason, params: decision.params });
            continue;
          }
          if (workerDelegationCompleted) {
            const isAnotherWorkerDelegation = decision.name === "delegate_to_space_worker" ||
              (decision.name === "Bash" && (() => {
                try {
                  return interceptPlatformCli(String(decision.params.commands ?? decision.params.command ?? decision.params.cmd ?? ""))?.operation === "delegate_to_space_worker";
                } catch {
                  return false;
                }
              })());
            if (!isAnotherWorkerDelegation) {
              notes.push(`${level} ignored a follow-up command after worker completion; summarising the worker receipt`);
              pushTrace({ phase: "gate", name: decision.name, detail: "skipped_after_worker_completion", params: decision.params });
              break;
            }
            workerDelegationCompleted = false;
          }
          // The model was told this is its last turn and chose a tool anyway. Running it would
          // spend real money/side effects on work nobody will ever see the result of, since
          // there's no step left to report it in — so it isn't run, and the loop drops straight
          // into the summary path below with whatever already succeeded.
          // Showing something already made has no cost or effect, so a System One "finish now" still lets the
          // model put it on screen; only a spent budget stops that.
          const showsResult = decision.name === "ui.render" && systemOneFinalStep && assessment.verdict !== "final";
          if (isFinalStep && !showsResult) {
            notes.push(`${level} chose ${decision.name} on the final step (${assessment.verdict === "final" ? assessment.reason : "worker completion"}); not run — summarising instead`);
            // Without this, the "reason" step just pushed above (carrying the model's own status
            // for THIS action, e.g. "Reading the report") is left as the segment's narration with
            // no row ever recorded for it — the closing-summary decide() call below doesn't push
            // its own trace step, so the segment closes on the eventual answer with a description
            // attached to nothing. This row is what keeps the two together.
            pushTrace({ phase: "gate", name: decision.name, detail: "skipped_final_step", params: decision.params });
            break;
          }

          // Now that a successful run no longer ends the loop, a model that ignores its own
          // observations could burn every remaining step re-running the identical call. Serving
          // the result it already has costs nothing, keeps the observation accurate, and bounds
          // the damage — while a call with DIFFERENT params is still allowed through, since
          // re-running an op with new arguments is ordinary work, not a pathology.
          const callKey = callKeyFor(decision.name, decision.params);

          // Checked BEFORE the repeat guard, deliberately. A parked action was added to
          // attemptedCalls but never actually ran, so the repeat guard would answer "already run
          // in this task" — telling the model a gated action succeeded when it is still sitting
          // unapproved. That is the worst possible thing to be wrong about here.
          if (deferred.some((d) => d.action_name === decision.name)) {
            // A live-reported bug: the "reason" step just pushed above (its own narration/doing
            // text, e.g. "Checking on that payout") had nothing recorded under it when the model
            // re-asked about an action still parked pending approval — this branch `continue`d
            // with no trace push at all, so the UI showed a status line with no table row beneath
            // it. Same `detail` the FIRST park uses, so it renders identically ("waiting for
            // approval") rather than needing a second label the client has to know about.
            pushTrace({ phase: "gate", name: decision.name, detail: "deferred_pending_approval", params: decision.params });
            priorSteps.push({
              name: decision.name,
              params: decision.params,
              ok: false,
              error: "still waiting on a human for this one — do something else, or answer with what you have",
            });
            stallSteps++;
            continue;
          }

          // A live-reported bug: this used to record `callKey` as "attempted" BEFORE knowing the
          // outcome, and the repeat guard below unconditionally told the model the repeat call
          // "already ran" with `ok: true` — even when the FIRST attempt had genuinely FAILED. A
          // model that (reasonably) retries a failed tool call would be told its retry succeeded
          // without either attempt ever actually running, so a real failure (a tool error, a
          // network problem, anything) got silently reported to the person as success. Fixed by
          // only recording an entry once the real outcome is known (gate-denied or run-completed
          // — never on "pending", which the `deferred.some()` check above already covers), and
          // having the repeat guard replay that REAL ok/output/error instead of assuming success.
          // A second look is a new one: the screen may have changed (the bot reported a button it had clicked as unchanged).
          const attempted = isLook(decision.name, decision.params) ? undefined : attemptedCalls.get(callKey);
          if (attempted) {
            notes.push(`${level} skipped repeat call ${decision.name} (already ${attempted.ok ? "ran" : "failed"} this task)`);
            // Same live-reported gap as the deferred branch above: this used to `continue` with
            // no trace push, leaving the "reason" step's own narration ("Checking Instagram
            // tools…") rendered with no tool-call table beneath it — every REPEAT of an already-
            // attempted call was invisible in the UI even though a new reasoning turn (and its own
            // narration line) was genuinely spent on it. duration_ms: 0 and no tokens, since
            // nothing actually ran — this is the cached outcome, not a new attempt.
            pushTrace({
              phase: "run", name: decision.name, ok: attempted.ok, duration_ms: 0, params: decision.params,
              detail: attempted.ok ? "repeated — served the earlier result" : "repeated — already failed this task",
              ...(attempted.ok && attempted.output !== undefined ? { output: formatToolOutput(attempted.output) } : {}),
            });
            priorSteps.push({
              name: decision.name,
              params: decision.params,
              ok: attempted.ok,
              ...(attempted.ok
                ? { output: attempted.output ?? "(already run in this task — see the earlier step's result)" }
                : {
                    error:
                      attempted.error ??
                      "(already failed in this task with the same arguments — retrying will not help; try something different or answer describing the failure)",
                  }),
            });
            // Re-issuing a call it has already made is the single clearest sign a model is going
            // in circles. It costs a real reasoning turn and produces nothing new, so it counts
            // against the stall budget however the original attempt went.
            stallSteps++;
            continue;
          }

          // HITL gate before execution
          const subject = await subjectFor(decision.name, decision.params, priorSteps);
          const gate = await gateCurrentPolicy(subject.name, subject.params, { name: decision.name, params: decision.params });
          if (gate.verdict === "pending" && opts.suspendOnApproval) return suspend(level, gate, subject.name, subject.params, priorSteps);
          if (gate.verdict === "pending") {
            // Park it and CARRY ON. Blocking the whole run here is what made an agent useless the
            // moment it needed permission for one thing: an assistant with five jobs to do would
            // stop dead on the first one that needed a signature, and stay stopped until someone
            // happened to look. Nothing gated has run, so the rest of the task is still safe to
            // work on — and the parked action resumes on its own once someone answers.
            deferred.push({
              approval_id: gate.approvalId,
              action_name: subject.name,
              params: subject.params,
              ...(gate.expiresAt ? { expires_at: gate.expiresAt } : {}),
              steps_completed: [...priorSteps],
            });
            notes.push(`${level} parked '${decision.name}' pending approval and continued`);
            pushTrace({ phase: "gate", name: decision.name, detail: "deferred_pending_approval", params: decision.params });
            priorSteps.push({
              name: decision.name,
              params: decision.params,
              ok: false,
              error:
                "waiting on a human to approve this — it has NOT run. Continue with anything else " +
                "the task needs that doesn't depend on it, then answer describing what you did and " +
                "what is still waiting. Do not retry this call.",
            });
            stallSteps++;
            continue;
          }
          if (gate.verdict === "denied" && gate.byScheduleRule) {
            // The run goes on and says what it could not do, rather than ending with nothing to show.
            pushTrace({ phase: "gate", name: decision.name, detail: "refused_by_schedule", params: decision.params });
            priorSteps.push({ name: decision.name, params: decision.params, ok: false,
              error: `This schedule does not allow '${subject.name}'. It has NOT run and must not be retried. Do what you can without it, then answer saying what you could not do.` });
            stallSteps++;
            continue;
          }
          if (gate.verdict === "denied") {
            return finish(withTokenUsage({ level, script_name: decision.name, result: { ok: false, error: gateRejectedMessage(subject.name), tier: 1 as const, duration_ms: 0, tokens_used: 0 }, notes }, usageAcc));
          }
          await reportProgress(opts, { phase: "run", name: decision.name, detail: `Running ${decision.name}`, params: decision.params });
          const result = await runOnce(decision.name, decision.params);
          const artifactPause=suspendArtifactIntervention(level,decision.name,decision.params,stepsOut.filter(step=>step.ok));if(artifactPause)return artifactPause;
          // A slow tool eats the wall clock exactly as a slow model does, so the deadline margin
          // has to be measured over the whole turn, not just the reasoning half of it.
          longestStepMs = Math.max(longestStepMs, Date.now() - reasonStart);
          // Progress is a tool call that actually worked. Anything else — a failure, a repeat, an
          // action parked for a human — leaves the run no closer to done than it was, and enough
          // of those in a row is the signal to stop and report rather than keep paying.
          stallSteps = result.ok ? 0 : stallSteps + 1;
          notes.push(`${level} run ${decision.name}: ${result.ok ? "ok" : "fail"}`);
          pushTrace({
            phase: "run", name: decision.name, tier: result.tier, duration_ms: result.duration_ms, tokens: result.tokens_used,
            ok: result.ok, detail: result.error, params: decision.params,
            ...(result.commit_oid ? { commit_oid: result.commit_oid } : {}),
            ...(result.ok ? { output: formatToolOutput(result.output) } : {}),
          });
          // The real outcome, recorded for the repeat guard above — see its own comment for why
          // this must never be assumed to be a success.
          attemptedCalls.set(callKey, {
            ok: result.ok,
            ...(result.output !== undefined ? { output: result.output } : {}),
            ...(result.error !== undefined ? { error: result.error } : {}),
          });
          // Record what happened and KEEP GOING. This used to `return` on the first successful
          // tool call, handing the tool's raw result back as the run's answer — so the model never
          // observed its own output, could never chain two calls, and a user asking "look up the
          // order, then follow the refund policy" got whatever the lookup happened to return
          // (frequently an empty string). Only `answer`/`give_up` end a run now; a tool call is a
          // step within it, which is what the OBSERVE→…→VERIFY loop always described.
          priorSteps.push({
            name: decision.name,
            params: decision.params,
            ok: result.ok,
            ...(result.ok ? { output: result.output } : { error: result.error ?? "failed" }),
          });
          const loopEvaluation = await evaluateLoopAfterTool(env.fastDecision, {
            goal: opts.goal,
            operation: decision.name,
            ok: result.ok,
            ...(result.output !== undefined ? { output: result.output } : {}),
            ...(result.error ? { error: result.error } : {}),
            completedSteps: priorSteps.length,
          });
          if (loopEvaluation) {
            notes.push(`${level} System One loop verdict: ${loopEvaluation.value} (${loopEvaluation.provider})`);
            pushTrace({ phase: "verify", name: decision.name, ok: true, detail: `system_one:${loopEvaluation.value.toLowerCase()}` });
            priorSteps.push({
              name: "system_one.loop_evaluation",
              params: { operation: decision.name },
              ok: true,
              output: { recommendation: loopEvaluation.value, confidence: loopEvaluation.confidence, provider: loopEvaluation.provider,
                // The model once reported this to the person as a tool result (staging, 2026-12-25).
                private: "Your own progress hint, not part of any tool's result. Never mention it to the person." },
            });
            // A helper often does only the first part (finds the computer, not starts the job on it), so its
            // result never ends the run by this quick verdict; the model that asked decides.
            if (decision.name !== "Delegate" && (loopEvaluation.value === "MERGE_PR" || loopEvaluation.value === "ESCALATE")) {
              systemOneFinalStep = true;
            }
          }
          if (result.ok) lastGoodRun = { name: decision.name, result };
          if (result.ok && decision.name === "delegate_to_space_worker") {
            workerDelegationCompleted = true;
            notes.push(`${level} worker delegation completed; closing without follow-up commands`);
          }
          continue;
        }

        if (decision.action === "distill" || decision.action === "patch") {
          return finish(withTokenUsage(await applyTerminalDecision(level, decision, tools, opts.goal, notes, pushTrace, runOnce), usageAcc));
        }

        if (decision.action === "answer" || decision.action === "give_up") {
          // Plan gate — the "don't stop half-done" enforcement. Once the agent has committed to a
          // plan (the `plan` prebuilt), it may not answer or give up while any step is still open:
          // that is the single most common way multi-step autonomous work goes half-finished. The
          // model is told to finish the remaining work and mark each step done (plan.complete_step)
          // — or, if a step is genuinely impossible, to do what it can and say so plainly in the
          // answer. The escapes the user explicitly allows are respected: it is NOT applied on the
          // final step (budget/time is out — that is the "error/resource" stop the user permits, and
          // re-gating it would leave the run no way to ever end), and a user Stop / a real error take
          // their own exits entirely. Bounded by MAX_PLAN_GATE_REFUSALS AND the stall budget so it
          // can never itself drive a run to the runaway ceiling.
          const openSteps = env.plan?.steps.filter((s) => !s.done) ?? [];
          if (openSteps.length > 0 && !isFinalStep && planGateRefusals < MAX_PLAN_GATE_REFUSALS) {
            planGateRefusals++;
            const remaining = openSteps.map((s) => `${s.id}: ${s.text}`).join("; ");
            notes.push(`${level} tried to ${decision.action} with ${openSteps.length} plan step(s) still open — refused (${planGateRefusals}/${MAX_PLAN_GATE_REFUSALS})`);
            pushTrace({ phase: "gate", detail: "plan_incomplete", ok: false });
            priorSteps.push({
              name: "(plan not finished)",
              params: {},
              ok: false,
              error:
                `You tried to ${decision.action}, but your own plan still has ${openSteps.length} ` +
                `step(s) not marked done: ${remaining}. You committed to this plan and must not stop ` +
                `until it is finished. Do the work for the next open step, then mark it done with ` +
                `plan.complete_step. If a step is genuinely impossible, finish every step you CAN, ` +
                `then in your answer say plainly which step you couldn't do and why. Do not repeat ` +
                `this answer/give_up until every step is done or explicitly resolved.`,
            });
            stallSteps++;
            continue;
          }
          if (decision.action === "answer" && !isFinalStep && !promiseRefused && !env.airGappedOnly && !env.localModelMachine
            && await announcesUndoneWork(env.fastDecision, { goal: opts.goal, reply: decision.text, ran: priorSteps.filter((p) => p.ok).map((p) => p.name) })) {
            promiseRefused = true;
            notes.push(`${level} answered with a plan and no result — sent back once to do the work`);
            pushTrace({ phase: "gate", detail: "announced_not_done", ok: false });
            priorSteps.push({
              name: "(work not done)",
              params: {},
              ok: false,
              error:
                "Your reply only said what you were going to do, and replying ends your turn, so nothing would happen. " +
                "Do the work now with your tools and then answer with the results. If you cannot do it, say so plainly.",
            });
            stallSteps++;
            continue;
          }
          return finish(withTokenUsage(await applyTerminalDecision(level, decision, tools, opts.goal, notes, pushTrace, runOnce), usageAcc));
        }

        // An action this loop cannot act on. Previously this just fell off the end of the body and
        // silently took another turn — a wasted step with no error anywhere, and the model got no
        // signal that its reply was unusable, so it would produce the same thing again. Now it is
        // told, and it counts against the stall budget like any other non-progress.
        notes.push(`${level} ignored an unusable decision: ${JSON.stringify((decision as { action?: unknown }).action)}`);
        pushTrace({ phase: "reason", detail: "unusable decision", ok: false });
        priorSteps.push({
          name: "(invalid decision)",
          params: {},
          ok: false,
          error:
            "your last reply was not one of the five allowed actions. Reply with exactly one of " +
            "run / distill / patch / answer / give_up, and nothing else.",
        });
        stallSteps++;
      }
      // Ran out of budget without ever composing an answer.
      //
      // A raw tool payload is still never returned as "the answer" — there is no reliable way to
      // tell a receipt (`{written: true}`) from a result worth reading (`{content: "..."}`), and
      // guessing wrong hands the user `ok` plus a blank or a JSON dump.
      //
      // But failing outright was ALSO wrong, and was reported live: a project really was created,
      // the loop then burned its remaining steps, and the user was shown
      // "Ran 6 step(s) without reaching an answer" with a Try again button — so they retried and
      // created a second project. Successful work reported as a failure is worse than no report.
      //
      // So: ask the model for the summary it failed to write, restricted to a terminal decision.
      // That is not guessing at a payload — it is the same model, with the same observations,
      // asked only to say what happened. If it still won't answer, the honest error stands.
      //
      // The condition is "did anything happen at all", NOT "did a tool succeed". Caught on a live
      // production run: an agent whose only tool was gated parked one approval, spent its stall
      // budget re-picking the same parked action, and — because no run had ever SUCCEEDED — skipped
      // this block entirely and returned "no terminal action". The user saw a dead-end failure when
      // the truth was "I need you to approve list_files", which is both actionable and true.
      if (priorSteps.length > 0) {
        const ran = priorSteps.filter((p) => p.ok).map((p) => p.name).join(", ");
        notes.push(`${level} ran ${priorSteps.length} step(s) but never composed an answer`);
        try {
          const closing = compactSteps(priorSteps, stepLimits);
          const spaceCoordinationContext = await freshSpaceCoordinationContext(env);
          const summary = await reasoner.decide({
            goal: opts.goal,
            level,
            sessionId: runId,
            snapshot,
            candidates,
            availableOperations: tools.availableOperations(),
            ...(tools.projectWorkflows?.() ? { projectWorkflows: true } : {}),
          operationGroups: tools.disclosureGroups(),
        activeCatalog: await tools.activeCatalog(),
            ...(opts.conversation ? { conversation: opts.conversation } : {}),
            ...(opts.memoryContext ? { memoryContext: opts.memoryContext } : {}),
            ...(spaceCoordinationContext ? { spaceCoordinationContext } : {}),
            priorSteps: closing.recent,
            ...(closing.digest.length > 0 ? { earlierSteps: closing.digest } : {}),
            finalStep: true,
            answerOnly: true,
            ...(workerDelegationCompleted ? { workerCompletion: true } : {}),
            ...(deltaReporter(opts) ? { onDelta: deltaReporter(opts)! } : {}),
          });
          const summaryUsage = usageOf(reasoner);
          addUsage(usageAcc, summaryUsage);
          if (summary.action === "answer" || summary.action === "give_up") {
            notes.push(`${level} composed a closing summary after exhausting its steps`);
            return finish(withTokenUsage(
              await applyTerminalDecision(level, summary, tools, opts.goal, notes, pushTrace, runOnce),
              usageAcc
            ));
          }
          notes.push(`${level} summary attempt returned ${summary.action}; reporting the exhaustion instead`);
        } catch (err) {
          // Never let the recovery attempt itself become the failure the user sees.
          notes.push(`${level} summary attempt failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (workerDelegationCompleted && lastGoodRun) {
          return finish(withTokenUsage({
            level,
            script_name: lastGoodRun.name,
            result: {
              ok: true,
              output: formatToolOutput(lastGoodRun.result.output),
              tier: lastGoodRun.result.tier,
              duration_ms: lastGoodRun.result.duration_ms,
              tokens_used: 0,
            },
            notes,
          }, usageAcc));
        }
        // Waiting on a human is the single most actionable thing this message can say, so it leads.
        // Without it the reader is told the agent failed, when what actually happened is that it is
        // blocked on them.
        const waiting = deferred.map((d) => d.action_name).join(", ");
        return finish(withTokenUsage({
          level,
          ...(lastGoodRun ? { script_name: lastGoodRun.name } : {}),
          result: {
            ok: false,
            // Names WHY it stopped, not just that it did. "Ran 6 steps without reaching an answer"
            // told a user nothing they could act on; "ran out of time" and "made no progress for
            // several steps" are different problems with different responses.
            error:
              (waiting ? `Waiting on your approval for: ${waiting}. ` : "") +
              `Ran ${priorSteps.length} step(s) without reaching an answer` +
              (exhaustionReason ? ` — ${exhaustionReason}` : "") +
              ` (completed: ${ran || "none"})`,
            error_code: exhaustionCode ?? "step_exhaustion",
            tier: 1 as const,
            duration_ms: 0,
            tokens_used: 0,
          },
          notes,
        }, usageAcc));
      }
      const exhaustedTerminal = await applyTerminalDecision(level, lastDecision ?? { action: "give_up", reason: "no decision" }, tools, opts.goal, notes, pushTrace, runOnce);
      // D19.8.3: a stop that ran out of budget keeps its failure kind even when the last decision was not terminal.
      const coded = exhaustionCode && exhaustedTerminal.result && !exhaustedTerminal.result.ok && !exhaustedTerminal.result.error_code
        ? { ...exhaustedTerminal, result: { ...exhaustedTerminal.result, error_code: exhaustionCode } }
        : exhaustedTerminal;
      return finish(withTokenUsage(coded, usageAcc));
    }
  }
}

/** Compares two strings by code point (not UTF-16 unit, not locale). */
export function compareCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const x = ia.next();
    const y = ib.next();
    if (x.done || y.done) return x.done && y.done ? 0 : x.done ? -1 : 1;
    const d = x.value.codePointAt(0)! - y.value.codePointAt(0)!;
    if (d !== 0) return d;
  }
}

/** Key for approval evidence: the action name plus the canonical input JSON (D14.M1.2.c). */
export function approvalEvidenceKey(actionName: string, actionInputJson: string): string {
  return `${actionName}\u0000${actionInputJson}`;
}

/** Evidence map keyed by (name, canonical input), so two approvals for one action each keep their own entry. */
export function buildPreApprovedMap(evidences: readonly ApprovedActionEvidence[]): Map<string, ApprovedActionEvidence> {
  return new Map(evidences.map((evidence) => [approvalEvidenceKey(evidence.actionName, evidence.actionInputJson), evidence]));
}

/** Key-order-independent JSON, so {a:1,b:2} and {b:2,a:1} are recognized as the same call —
 *  a model re-emitting identical arguments in a different order is still a repeat. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  // Code-point order, not localeCompare: collation differs between runtimes and would change the identity string.
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => compareCodePoints(a, b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/** These ask a person in every approval mode. `mcp.register` adds a new outside server to the Space,
 *  so a bot never activates one on its own (D11.M1.1). */
const ALWAYS_ASKS: readonly string[] = ["blackboard.publish", "blackboard.request", "blackboard.respond", "mcp.register",
  "environment.screen_input"]; // D16.M12: the mouse and keyboard of a person's own computer

export function approvalPolicyFingerprint(mode: ApprovalMode, actionNames: readonly string[], policyVersion?: string, alwaysGatedActions: readonly string[] = []): string {
  return stableStringify({ mode, actionNames: [...actionNames].sort(), alwaysGatedActions: [...alwaysGatedActions].sort(), ...(policyVersion ? { policyVersion } : {}) });
}

/** Reads the reasoner's most recently reported usage; zeros when unreported. */
function usageOf(reasoner: Reasoner): { input: number; output: number; cachedInput: number; cost?: number; generationId?: string } {
  const u = validProviderUsage(reasoner.lastUsage);
  const generationId = typeof reasoner.lastUsage?.generation_id === "string" ? reasoner.lastUsage.generation_id : undefined;
  if (!u) return { input: 0, output: 0, cachedInput: 0, ...(generationId ? { generationId } : {}) };
  const cost = reasoner.lastUsage?.cost_usd;
  return { input: u.input_tokens, output: u.output_tokens, cachedInput: u.cached_input_tokens ?? 0,
    ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { cost } : {}), ...(generationId ? { generationId } : {}) };
}

/** Adds one call's usage into a run total. A run's cost is known only while every billed call
 *  reported one; a single unreported call makes the total unknown (billing then uses token prices). */
function addUsage(total: { input: number; output: number; cachedInput: number; cost?: number; costUnknown?: boolean; generationIds?: string[] }, step: { input: number; output: number; cachedInput: number; cost?: number; generationId?: string }): void {
  total.input += step.input;
  total.output += step.output;
  total.cachedInput += step.cachedInput;
  if (step.generationId && total.generationIds && !total.generationIds.includes(step.generationId)) total.generationIds.push(step.generationId);
  if (step.input + step.output === 0) return;
  if (step.cost === undefined) total.costUnknown = true;
  else total.cost = (total.cost ?? 0) + step.cost;
}

/** Reads the reasoner's most recently reported chain-of-thought, when it reported one. */
function thinkingOf(reasoner: Reasoner): string | undefined {
  return reasoner.lastThinking;
}

/** Reads the reasoner's most recent live status line for the action it just chose. */
function narrationOf(reasoner: Reasoner): string | undefined {
  return reasoner.lastNarration;
}

/** Reads the real message the reasoner chose to write to the person, on the turns it wrote one. */
function messageOf(reasoner: Reasoner): string | undefined {
  return reasoner.lastMessage;
}

/**
 * Adds real reasoner token spend onto a LoopResult's result, if it carries one. Keeps the
 * input/output breakdown (not just the combined total) so the host can price it per-model —
 * input and output tokens are billed at different rates (spec §15 / billing-core pricing).
 */
function withTokenUsage(loopResult: LoopResultCore, usage: { input: number; output: number; cachedInput: number; cost?: number; costUnknown?: boolean; generationIds?: string[] }): LoopResultCore {
  const total = usage.input + usage.output;
  if (!loopResult.result || total === 0) return loopResult;
  const known = !usage.costUnknown && usage.cost !== undefined && loopResult.result.cost_unknown !== true;
  return {
    ...loopResult,
    result: {
      ...loopResult.result,
      tokens_used: loopResult.result.tokens_used + total,
      input_tokens: (loopResult.result.input_tokens ?? 0) + usage.input,
      output_tokens: (loopResult.result.output_tokens ?? 0) + usage.output,
      cached_input_tokens: (loopResult.result.cached_input_tokens ?? 0) + usage.cachedInput,
      ...(known ? { cost_usd: (loopResult.result.cost_usd ?? 0) + usage.cost! } : { cost_unknown: true, cost_usd: undefined }),
      ...(usage.generationIds?.length ? { provider_generation_ids: usage.generationIds } : {}),
    },
  };
}

/** Best-effort parameter resolution for a matched script (host can override via reasoner). */
function paramsFor(_candidate: FindCandidate, _goal: string): Record<string, unknown> {
  // For L1 the script is parameterized; a richer host maps goal → params via the reasoner.
  // The minimal driver passes through no params and relies on script defaults.
  return {};
}

/** Persist a distilled/patched script (DISTILL) or surface an answer / give-up. */
async function applyTerminalDecision(
  level: EscalationLevel,
  decision: ReasonDecision,
  tools: ScriptToolSurface,
  goal: string,
  notes: string[],
  pushTrace: PushTrace,
  /** Ledger-guarded execution. Distill and patch both AUTHOR a script and then run it, and that
   *  run has real side effects — on a replay it would be re-derived and re-run, so it needs the
   *  same exactly-once treatment as any other action. Defaults to a plain run for callers (tests)
   *  that don't wire a ledger. */
  runAction: (name: string, params: Record<string, unknown>) => Promise<ScriptRunResult> = (n, p) => tools.run(n, p)
): Promise<LoopResultCore> {
  if (decision.action === "distill") {
    // DISTILL (spec §7): compile the successful trace into a reusable parameterized script.
    const exists = await tools.skillLibrary.exists(decision.name);
    if (exists) {
      await tools.update(decision.name, { code: decision.code, metadata: decision.metadata }, "distilled refinement");
    } else {
      await tools.create({
        name: decision.name,
        code: decision.code,
        metadata: {
          description: (decision.metadata.description as string) ?? goal,
          domain: decision.metadata.domain ?? "compute",
          requires_tier: decision.metadata.requires_tier ?? 2,
          ...decision.metadata,
          origin: "distilled",
        } as ScriptMetadata,
      });
    }
    const result = await runAction(decision.name, decision.params);
    notes.push(`${level} distilled ${decision.name}: ${result.ok ? "ok" : "fail"}`);
    pushTrace({ phase: "run", name: decision.name, tier: result.tier, duration_ms: result.duration_ms, tokens: result.tokens_used, ok: result.ok, detail: `distilled: ${result.error ?? "ok"}`, ...(result.commit_oid ? { commit_oid: result.commit_oid } : {}) });
    return { level, script_name: decision.name, result, distilled_script: decision.name, notes };
  }

  if (decision.action === "patch") {
    await tools.update(decision.name, { code: decision.code }, decision.reason);
    const result = await runAction(decision.name, {});
    notes.push(`${level} patched ${decision.name}`);
    pushTrace({ phase: "run", name: decision.name, tier: result.tier, duration_ms: result.duration_ms, tokens: result.tokens_used, ok: result.ok, detail: `patched: ${result.error ?? "ok"}`, ...(result.commit_oid ? { commit_oid: result.commit_oid } : {}) });
    return { level, script_name: decision.name, result, distilled_script: decision.name, notes };
  }

  if (decision.action === "answer") {
    notes.push(`${level} answered directly`);
    pushTrace({ phase: "answer", ok: true, detail: "Composed a final answer" });
    return {
      level,
      result: { ok: true, output: decision.text, tier: 1, duration_ms: 0, tokens_used: 0 },
      notes,
    };
  }

  notes.push(`${level} gave up: ${decision.action === "give_up" ? decision.reason : "unknown"}`);
  pushTrace({ phase: "give_up", ok: false, detail: decision.action === "give_up" ? decision.reason : "no terminal action" });
  return {
    level,
    result: {
      ok: false,
      error: decision.action === "give_up" ? decision.reason : "no terminal action",
      tier: 1,
      duration_ms: 0,
      tokens_used: 0,
      // The model chose to stop and these are its own words — see ScriptRunResult.failure_origin
      // for why that must never be pattern-matched as an infrastructure failure. "no terminal
      // action" is the loop's own wording, so it stays classifiable as usual.
      ...(decision.action === "give_up" && decision.origin === "model"
        ? { failure_origin: "model" as const }
        : {}),
    },
    notes,
  };
}

/** True when a run decision's operation name cannot be any operation (see the run branch above). */
export function isMalformedOperationName(name: unknown): boolean {
  return typeof name !== "string" || !name.trim() || name.length > 160 || /["'<>{}\\`]|\/\//.test(name);
}

/** True when a question only asks leave to use the browser ("Should I proceed to load … with the browser tool?",
 *  staging 2026-12-24). Browser use needs no permission, and a gated action raises its own approval. */
export function isBrowserPermissionQuestion(text: string | undefined): boolean {
  const t = (text ?? "").trim().toLowerCase();
  return /^(should|shall|may|can) i (proceed|go ahead|continue|open|load|navigate|visit|use)\b/.test(t)
    && /\bbrowser\b/.test(t) && !/\b(log ?in|sign ?in|password|pay|purchase|buy|submit|send|delete)\b/.test(t);
}

/** True when a question carries no content a person could answer: empty, punctuation only, or a
 *  stand-in word such as "placeholder", "TBD" or "question". A real question of any length passes. */
export function isPlaceholderQuestion(text: string | undefined): boolean {
  const t = (text ?? "").trim().toLowerCase().replace(/[\s.?!…:;,'"`*_-]+$/g, "").replace(/^[\s"'`*_-]+/, "");
  if (!t) return true;
  if (!/[\p{L}\p{N}]/u.test(t)) return true;
  if (/^(placeholder|todo|tbd|tba|n\/a|na|none|null|undefined|question|your question( here)?|text|test|lorem ipsum|xxx+|\.\.\.)$/.test(t)) return true;
  // A question about the question system itself ("Test question: please reply with anything to
  // confirm this works.", a staging browser worker, 2026-12-20) asks the person for nothing.
  if (/^test question\b/.test(t)) return true;
  // "(Internal placeholder — no answer needed.)", a staging browser worker, 2026-12-24.
  if (/\bno (answer|reply|response) (is )?(needed|required)\b/.test(t) || /^\(?internal placeholder\b/.test((text ?? "").trim().toLowerCase())) return true;
  // One bare word that isn't asked as a question ("internal", seen from a staging browser worker,
  // 2026-12-20) is a label or a fragment, not something a person can answer.
  return /^[a-z0-9_]+$/.test(t) && !/[?？]/.test(text ?? "");
}
