/**
 * The Execution Ladder (spec §8) — routes script.run to the right tier automatically.
 * The agent never picks a tier; it calls script.run(name, params) and the orchestrator
 * routes by the script's declared `requires_tier`.
 *
 *   Tier 1 — SQLite virtual FS           just-bash, Read/Edit and AST operations.
 *   Tier 2 — V8 Isolate (Dynamic Worker) TS/JS + HTTP fetch. No fs, no native bins.
 *   Tier 3 — Durable Workflow            multi-hour jobs and cron execution.
 *   Tier 4 — Kitesurf                     lightweight, scoped DOM observations.
 *   Interactive login/session and visual work explicitly escalate to Tier 5 within
 *   the run's ceiling. Receipts report the actual engine; failed mutations never retry
 *   on a second engine. Browser observation and image loading are separate commands.
 *   Tier 5 — Chromium                    visual/full-browser rendering.
 *   Tier 6 — Container (SandboxDO)       Full Linux, Python/bash and native compilers.
 *   General runtimes are project-scoped; extension binaries run in approved, digest-pinned
 *   task sidecars. WebContainers require a live consenting browser and declared compatibility.
 *   Neither a native incompatibility nor a browser disconnect permits a policy bypass.
 *
 * Tiers 2-5 execute arbitrary stored code and so are delegated to an injected
 * TieredCodeRunner (the concrete mechanism — Dynamic Worker Loader, browser proxy,
 * SandboxDO — lives in the host worker, not here). Tier 1 is implemented directly because
 * it is pure R2 and must always work even with no runner wired.
 */

import { executeVirtualShell } from "./r2-workspace.js";
import type {
  ExecutionTier,
  ScriptEngineEnv,
  ScriptRunResult,
  StoredScript,
} from "./types.js";
import type { FastDecisionGateway } from "@naelao/agent-sdk";
import { parseShell } from "./shell-parser.js";

export const EXECUTION_ENGINES = {
  1: "sqlite_fs",
  2: "isolate",
  3: "workflow",
  4: "kitesurf",
  5: "chromium",
  6: "container",
} as const satisfies Record<ExecutionTier, string>;

export type ExecutionEngine = (typeof EXECUTION_ENGINES)[ExecutionTier];

const NATIVE_COMMANDS = /(?:^|[;&|]\s*|\s)(?:cargo(?:\s+build|\s+test)?|rustc|gcc|g\+\+|clang|clang\+\+|cmake|make|docker|podman|apt(?:-get)?|apk|yum|dnf)(?:\s|$)/i;
const NATIVE_PACKAGES = /(?:@tensorflow\/tfjs-node|node-gyp|sharp|better-sqlite3|canvas|bcrypt|torch|tensorflow|opencv|cv2|scipy|numpy|pandas)/i;
const HEAVY_PYTHON_IMPORT = /^\s*(?:from|import)\s+(?:torch|tensorflow|cv2|opencv|scipy|numpy|pandas|sklearn|jax|xgboost)\b/m;
const NATIVE_BINARIES = new Set(["echo", "printf", "cat", "head", "tail", "grep", "sed", "awk", "find", "jq", "diff", "sort", "uniq", "wc", "pwd", "ls", "true", "false", "touch", "rm", "cp", "mv", "bash", "sh", "node", "npm", "pnpm", "yarn", "git", "python", "python3", "pip", "pip3", "cargo", "rustc", "gcc", "g++", "clang", "clang++", "cmake", "make", "docker", "podman", "apt", "apt-get", "apk", "yum", "dnf"]);
export function isDeclaredNativeCommand(name: string): boolean { return NATIVE_BINARIES.has(name); }
/** Said to the person when a bot may not use the cloud computer: what is needed, where it is turned on, and who can.
 * The owner or a Space admin may change it (spaces bot-owner-authority). */
export const CLOUD_COMPUTER_OFF = "This task needs the cloud computer, and this bot is not set to use it. "
  + "The bot's owner or a Space admin can turn it on: open the bot's settings, then Limits, More limits, "
  + "\"What it may run on\", and choose \"A computer of its own\".";
/** Ordinary shell words that may stand beside a native command in one script: the container's own bash runs them. */
const CONTAINER_SHELL_WORDS = new Set(["cd", "mkdir", "export", "set", "test", "[", "sleep", "tee", "tr", "cut", "basename", "dirname", "tar", "unzip", "gzip", "gunzip", "sha256sum", "chmod", "mktemp", "curl"]);
export function isContainerShellWord(name: string): boolean { return CONTAINER_SHELL_WORDS.has(name); }

/** Deterministic native pre-flight. It remains the fail-closed authority if System One is absent. */
export function requiresNativeCompilation(command: string): boolean {
  return NATIVE_COMMANDS.test(command) ||
    (/\b(?:npm|pnpm|yarn|pip3?|python3?\s+-m\s+pip)\s+(?:i|install|add|rebuild)\b/i.test(command) && NATIVE_PACKAGES.test(command)) ||
    HEAVY_PYTHON_IMPORT.test(command) ||
    (/\bpython3?\s+-c\b/i.test(command) && /\b(?:import|from)\s+(?:torch|tensorflow|cv2|opencv|scipy|numpy|pandas|sklearn|jax|xgboost)\b/i.test(command));
}

const LOCAL_VIRTUAL_COMMANDS = new Set(["cat", "head", "tail", "grep", "sed", "awk", "find", "jq", "diff", "sort", "uniq", "wc", "pwd", "echo", "printf", "ls", "true", "false", "touch", "rm", "cp", "mv", "naelao"]);
/**
 * D08.8.4 ruling (b): commands only the just-bash shell implements (`set` is a builtin there; yq/tar/zip/unzip are
 * its registered extras). The production virtual-posix shell cannot run them, so they are Tier 1 only when
 * just-bash is the active shell.
 */
export const JUST_BASH_EXTRA_COMMANDS: ReadonlySet<string> = new Set(["set", "yq", "tar", "zip", "unzip"]);
const JUST_BASH_VIRTUAL_COMMANDS: ReadonlySet<string> = new Set([...LOCAL_VIRTUAL_COMMANDS, ...JUST_BASH_EXTRA_COMMANDS]);

/**
 * D08.8.4 ruling (c), 2026-12-21: shell control words in command position are local syntax under just-bash.
 * `if`/`then`/`else`/`elif`/`fi`, `while`/`until`/`do`/`done`, `{`/`}`/`!`/`esac` are stripped; `for NAME [in …]`
 * and `case WORD in` are stripped with their header, and the word list of a `for` is data, not commands. What
 * remains is the command the shell would run, and it is classified as before. A word that is not in command
 * position (an argument, `echo then`) is never touched.
 */
const SHELL_CONTROL_WORDS: ReadonlySet<string> = new Set(["if", "then", "else", "elif", "fi", "while", "until", "do", "done", "{", "}", "!", "esac"]);
export function commandWordsAfterControlSyntax(words: readonly string[]): string[] {
  let rest = [...words];
  while (rest.length) {
    const head = rest[0]!;
    if (SHELL_CONTROL_WORDS.has(head)) { rest = rest.slice(1); continue; }
    if (head === "for") {
      rest = rest.slice(2);
      if (rest[0] === "in") return [];
      continue;
    }
    if (head === "case") {
      rest = rest.slice(2);
      if (rest[0] === "in") rest = rest.slice(1);
      continue;
    }
    break;
  }
  return rest;
}

export interface ExecutionRouteOptions {
  /** True only when the just-bash shell is the active Tier 1 shell (`JUST_BASH_ENABLED`). Default false. */
  justBash?: boolean;
}

/**
 * Tier-1 fallback for shapes the legacy subset parser cannot read (glob words, `NAME=( … )` array
 * assignments). Returns true only when every command word is a plain virtual-POSIX name. Quoted text is
 * blanked first so quoted `make` is not a command; any subshell, process substitution, background `&`,
 * or non-plain command word returns false and the caller keeps the conservative Tier 6 route.
 */
function onlyVirtualCommandsInUnparsedShell(command: string, localNames: ReadonlySet<string> = LOCAL_VIRTUAL_COMMANDS, controlSyntax = false): boolean {
  let scrubbed = "";
  let quote: string | undefined;
  let escaped = false;
  for (const c of command) {
    if (escaped) { scrubbed += "_"; escaped = false; continue; }
    if (c === "\\" && quote !== "'") { scrubbed += "_"; escaped = true; continue; }
    if (quote) { if (c === quote) quote = undefined; scrubbed += "_"; continue; }
    if (c === "'" || c === '"') { quote = c; scrubbed += "_"; continue; }
    scrubbed += c;
  }
  if (quote || escaped) return false;
  const shape = scrubbed.replace(/\b([A-Za-z_][A-Za-z0-9_]*)=\([^()]*\)/g, "$1=_");
  if (/[()`]|(?<!&)&(?!&)|[<>]\(/.test(shape)) return false;
  for (const segment of shape.split(/&&|\|\||[;|\n]/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean);
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    const commands = controlSyntax ? commandWordsAfterControlSyntax(words) : words;
    if (!commands.length) continue;
    const name = commands[0]!;
    if (!/^[A-Za-z0-9._-]+$/.test(name) || !localNames.has(name)) return false;
  }
  return true;
}

/**
 * D08.M1.a ruling (a), 2026-12-20: the body of a quoted heredoc (`<<'TAG'`) is literal text in bash, so a
 * `$(` inside it runs nothing. Empty the body and its closing tag so neither is read as a command.
 * An unquoted heredoc, and any body without its closing tag, is returned unchanged.
 */
export function blankQuotedHeredocBodies(command: string): string {
  const lines = command.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const start = /<<-?\s*'([A-Za-z_][A-Za-z0-9_]*)'/.exec(lines[i]!);
    if (!start) continue;
    let end = i + 1;
    while (end < lines.length && lines[end]!.trim() !== start[1]) end++;
    if (end >= lines.length) return command;
    for (let k = i + 1; k <= Math.min(end, lines.length - 1); k++) lines[k] = "";
    i = end;
  }
  return lines.join("\n");
}

/**
 * D08.M1.a ruling (a), arithmetic half: `$((…))` whose body has no parenthesis, `$` or backtick runs no
 * command, so it is replaced by `0` before the virtual-command check. Anything nested stays as it was.
 */
export function blankPureArithmeticExpansions(command: string): string {
  return command.replace(/\$\(\([^()`$]*\)\)/g, "0");
}

/** Classifies ordinary shell intent without revealing tier mechanics to the model. */
export function classifyExecutionRoute(command: string, options: ExecutionRouteOptions = {}): { tier: ExecutionTier; engine: ExecutionEngine; reason: string } {
  const localNames = options.justBash === true ? JUST_BASH_VIRTUAL_COMMANDS : LOCAL_VIRTUAL_COMMANDS;
  let parsed: ReturnType<typeof parseShell>;
  try { parsed = parseShell(command); }
  catch (error) {
    // The parser rejects command substitution because nested commands cannot be included in
    // the ordinary shell AST. Preserve the Tier 6 ceiling while code-exec returns a structured
    // capability error instead of failing before admission.
    if (error instanceof Error && error.message === "shell_substitution_not_supported") {
      // A `$(` inside a quoted heredoc body is literal (D08.M1.a ruling a). Only the body is blanked; any
      // `$(` left outside it still fails the virtual-command check and stays Tier 6.
      const blanked = blankPureArithmeticExpansions(blankQuotedHeredocBodies(command));
      if (blanked !== command && onlyVirtualCommandsInUnparsedShell(blanked, localNames, options.justBash === true))
        return { tier: 1, engine: EXECUTION_ENGINES[1], reason: "virtual_posix" };
      return { tier: 6, engine: EXECUTION_ENGINES[6], reason: "dynamic_execution_admission_required" };
    }
    // Glob words and array assignments are valid bash that the subset parser cannot read. When every
    // command word is a virtual-POSIX builtin they stay Tier 1; anything else is admitted at Tier 6
    // rather than failing the classifier.
    if (error instanceof Error && error.message.startsWith("unsupported_shell_operator:")) {
      return onlyVirtualCommandsInUnparsedShell(blankQuotedHeredocBodies(command), localNames, options.justBash === true)
        ? { tier: 1, engine: EXECUTION_ENGINES[1], reason: "virtual_posix" }
        : { tier: 6, engine: EXECUTION_ENGINES[6], reason: "unparsed_shell_admission_required" };
    }
    throw error;
  }
  let selected: { tier: ExecutionTier; reason: string } = { tier: 1, reason: "virtual_posix" };
  for (const { argv: rawArgv } of parsed.flatMap((pipeline) => pipeline.commands)) {
    const argv = options.justBash === true ? commandWordsAfterControlSyntax(rawArgv) : rawArgv;
    const name = argv[0];
    if (!name) continue;
    let route: typeof selected;
    if (localNames.has(name)) route = { tier: 1, reason: "virtual_posix" };
    else if (name === "workflow" || name === "schedule") route = { tier: 3, reason: "durable_workflow" };
    else if (name === "browse") route = argv.some((arg) => ["--screenshot", "--pdf", "--visual"].includes(arg)) ? { tier: 5, reason: "visual_browser" } : { tier: 4, reason: "dom_browser" };
    else if (name === "see") route = { tier: 5, reason: "on_demand_vision" };
    else if (isDeclaredNativeCommand(name)) route = { tier: 6, reason: "declared_native_command" };
    else if (name === "runtime") route = { tier: 1, reason: "runtime_discovery" };
    else if (["stripe", "gh", "r2", "resend", "twilio"].includes(name) || /^(ext|auto):/.test(name)) route = { tier: 2, reason: "registered_capability" };
    // An unknown executable may resolve to an explicitly installed sidecar binary. Reserve the
    // native ceiling during admission so a miss cannot run under a weaker project tier; the Bash
    // handler resolves that one exact command or returns a structured capability error.
    else route = { tier: 6, reason: "command_capability_discovery_required" };
    if (route.reason === "command_capability_discovery_required" || route.tier > selected.tier) selected = route;
  }
  return { ...selected, engine: EXECUTION_ENGINES[selected.tier] };
}

/**
 * Refine an execution route with the configured OpenRouter decision model before an isolate is created. The sentry may only
 * elevate to the Linux container; it can never downgrade a route selected by deterministic policy.
 */
export async function classifyExecutionRouteWithSentry(
  command: string,
  sentry?: Pick<FastDecisionGateway, "noul">,
  options: ExecutionRouteOptions = {}
): Promise<{ tier: ExecutionTier; engine: ExecutionEngine; reason: string; sentry?: { provider: "openrouter"; confidence?: number; model?: string } }> {
  const baseline = classifyExecutionRoute(command, options);
  if (!sentry || baseline.tier === 6 || baseline.reason === "command_capability_discovery_required" || baseline.tier === 1) return baseline;
  try {
    const decision = await sentry.noul({
      state: { command },
      instructions: "Does this shell command require native operating-system packages, compiled binaries, native build tools, or a full Linux environment that cannot run in a V8 isolate or Pyodide?",
      criteria: {
        true: "Requires native compilation, native dependencies, system packages, privileged OS behavior, or a full Linux process environment.",
        false: "Can run with virtual filesystem commands, JavaScript in V8, pure Python in Pyodide, a workflow, or a browser service.",
      },
      policyCode: "execution_native_preflight_v1",
      // Ambiguous predictions must preserve the deterministic route rather than spending a
      // container allocation. Native commands already caught by regex never depend on this gate.
      threshold: 0.75,
    });
    if (!decision.value || decision.provider === "deterministic") return baseline;
    return {
      tier: 6,
      engine: EXECUTION_ENGINES[6],
      reason: `${decision.provider}_native_preflight`,
      sentry: { provider: decision.provider, ...(decision.confidence !== undefined ? { confidence: decision.confidence } : {}), ...(decision.model ? { model: decision.model } : {}) },
    };
  } catch {
    return baseline;
  }
}

/** Run a stored script (agent-distilled / authored code) at its declared tier. */
export async function runStoredScript(
  env: ScriptEngineEnv,
  script: StoredScript,
  args: Record<string, unknown>
): Promise<ScriptRunResult> {
  const tier = script.metadata.requires_tier;
  const started = Date.now();

  if (!script.code) {
    return {
      ok: false,
      error: `Script ${script.metadata.name} has no code to execute`,
      tier,
      duration_ms: Date.now() - started,
      tokens_used: 0,
    };
  }

  if (tier === 1) {
    const op =
      (args["op"] as "read" | "write" | "delete" | "list" | "grep") || "read";
    const result = await executeVirtualShell(env, op, args);
    return { ...result, actual_tier: 1, engine: "sqlite_fs" };
  }

  // §A1.17 Phase J: a script tagged runtime:"workflow" dispatches to a durable CF Workflow
  // instance instead of running synchronously here — for long-running/cron automations that
  // must survive restarts or run for hours/days without holding an isolate or this DO awake.
  // Orthogonal to tier (which still governs what the eventual execution may do).
  if (script.metadata.runtime === "workflow") {
    if (!env.workflowRunner) {
      return {
        ok: false,
        error: `Script '${script.metadata.name}' is marked runtime:"workflow" but no workflow runner is wired in this environment`,
        tier,
        actual_tier: 3,
        engine: "workflow",
        duration_ms: Date.now() - started,
        tokens_used: 0,
      };
    }
    try {
      const { id } = await env.workflowRunner.start({
        name: script.metadata.name,
        args,
        spaceId: env.spaceId,
        agentId: env.agentId,
        tenantId: env.tenantId,
        ...(env.projectId ? { projectId: env.projectId } : {}),
        ...(env.airGappedOnly ? { airGappedOnly: true } : {}),
      });
      return {
        ok: true,
        output: { workflow_id: id, status: "started" },
        tier,
        actual_tier: 3,
        engine: "workflow",
        duration_ms: Date.now() - started,
        tokens_used: 0,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        tier,
        actual_tier: 3,
        engine: "workflow",
        duration_ms: Date.now() - started,
        tokens_used: 0,
      };
    }
  }

  // Tiers 2-5: delegate to the injected runner.
  if (!env.codeRunner) {
    return {
      ok: false,
      error: `Execution tier ${tier} is unavailable in this environment (no code runner wired)`,
      tier,
      duration_ms: Date.now() - started,
      tokens_used: 0,
    };
  }

  if (env.projectId && script.metadata.container_image && !script.metadata.container_installation_id) {
    return { ok: false, error: "project_extension_installation_required", tier, actual_tier: 6, engine: "container",
      duration_ms: Date.now() - started, tokens_used: 0 };
  }

  try {
    const workerHead = env.workspaceBranch?.startsWith("workers/") && env.workspaceManifestRead
      ? (await env.workspaceManifestRead())?.head : undefined;
    if (env.workspaceBranch?.startsWith("workers/") && env.workspaceManifestRead
      && (!workerHead || workerHead.branch !== env.workspaceBranch || !Number.isSafeInteger(workerHead.revision)
        || workerHead.revision < 1 || !workerHead.manifestHash || !/^[a-f0-9]{64}$/.test(workerHead.manifestHash))) {
      return { ok: false, error: "container_worker_workspace_head_unavailable", tier, actual_tier: tier, engine: "container", duration_ms: Date.now() - started, tokens_used: 0 };
    }
    return await env.codeRunner.run({
      name: script.metadata.name,
      code: script.code,
      tier,
      args,
      spaceId: env.spaceId,
      agentId: env.agentId,
      tenantId: env.tenantId,
      ...(env.maxTier !== undefined ? { maxTier: env.maxTier } : {}),
      ...(script.metadata.code_capabilities ? { capabilities: script.metadata.code_capabilities } : {}),
      ...(script.metadata.code_language ? { language: script.metadata.code_language } : {}),
      ...(env.runId ? { runId: env.runId } : {}),
      ...(env.taskId ? { taskId: env.taskId } : {}),
      ...(env.humanInvokerId ? { userId: env.humanInvokerId } : {}),
      ...(env.executionSignal ? { signal: env.executionSignal } : {}),
      ...(env.projectId ? { projectId: env.projectId } : {}),
      ...(env.workspaceBranch ? { workspaceBranch: env.workspaceBranch } : {}),
      ...(workerHead ? { workspaceRevision: workerHead.revision, workspaceManifestHash: workerHead.manifestHash } : {}),
      ...(script.metadata.container_image && env.projectId
        ? { projectRuntimeInstallationId: script.metadata.container_installation_id!, projectRuntimeImage: script.metadata.container_image }
        : script.metadata.container_image ? { containerImage: script.metadata.container_image } : {}),
      ...(script.metadata.container_image && env.projectId ? {}
        : script.metadata.container_installation_id ? { installationId: script.metadata.container_installation_id } : {}),
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      tier,
      duration_ms: Date.now() - started,
      tokens_used: 0,
    };
  }
}

/** Human-readable tier description (for logs/observability). */
export function tierLabel(tier: ExecutionTier): string {
  return (
    {
      1: "T1 direct-vfs",
      2: "T2 v8-isolate",
      3: "T3 workflow",
      4: "T4 kitesurf-browser",
      5: "T5 chromium-browser",
      6: "T6 container-sandbox",
    } as const
  )[tier];
}
