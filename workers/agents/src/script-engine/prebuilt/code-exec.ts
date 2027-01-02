/**
 * code-exec (spec "Platform Skills" §code-exec, byte ~676541) — execute code in Python,
 * Bash, or TypeScript. Operations: code.execute_python, code.execute_bash, code.run_js — plus
 * `Bash`, an alias for code.execute_bash matching the Claude-Code-shaped REPL primitive naming
 * r2-workspace.ts's Read/Edit/Write/Grep/Glob use (resolved via tool-surface.ts's
 * RENAMED_OPERATIONS, "bash"/"execute_bash" -> "Bash").
 *
 *   - run_js         → Tier 2 isolate — no ambient file or network access.
 *   - execute_python → Tier 2 provider Python/Wasm — bounded pure computation.
 *   - execute_bash   → virtual commands first, then authorized Tier 6 native execution.
 * Python dependencies/OS work require explicit authorized native execution; an unavailable
 * lightweight runtime never silently allocates a container.
 *
 * The Tier-5 harnesses below are platform-authored (not agent-authored), so they carry the
 * same trust level as every other prebuilt op; the agent only ever supplies `args`, never code
 * that runs outside this fixed wrapper.
 *
 * BASH_HARNESS's failure path deliberately still THROWS (never returns a normal
 * `{exit_code, ...}` object on a non-zero exit) — runTier()'s outer wrapper below treats a
 * non-throwing harness result as `ok:true`, and this op's caller (ScriptToolSurface.run, the
 * loop's repeat-guard, the action ledger, distill-a-fix-for-a-failure guidance) all depend on a
 * genuinely failed command coming back as `ok:false`. What changed from the plain `execSync`
 * version: async `exec` (a blocking `execSync` call inside a long-lived, potentially warm
 * container harness process is a real concurrency hazard for any OTHER request that process is
 * serving concurrently — see NaelaoAgentDO/Phase-K's own note on this), stdout squashed to a
 * short confirmation on a genuinely-silent success (nothing for the model to parse), and a
 * failure's stderr trimmed to its last 15 lines (Node's raw exec error can otherwise be enormous).
 */

import { mayOpen, noteResult, MADE_UP_REFUSAL } from "../web-addresses.js";
import { isReadOnlyAppCall } from "../app-reads.js";
import { isLookup } from "../shell-reads.js";
import { isSend, isWebLookup, writtenCommands } from "../shell-sends.js";
import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";
import { machinePrefix, workspacePrefix, type ExecutionTier } from "../types.js";
import { canRunVirtually, executeVirtualPosix } from "../virtual-posix.js";
import { shortCall } from "./mcp-short-answer.js";
import { executeJustBash, justBashEnabled, type JustBashExtensionCommands } from "../just-bash-shell.js";
import { createSqlite3Command, type Sqlite3Backend } from "../shell-extras/sqlite3.js";
import { buildJsShellHarness, buildPythonShellHarness, createRuntimeCommands, type RuntimeRunResult } from "../shell-extras/runtime-commands.js";
import { parseCliWords, interceptPlatformWords } from "../virtual-cli.js";
import { parseShell } from "../shell-parser.js";
import { virtualFsList, virtualFsWrite, virtualFsDelete } from "../r2-workspace.js";
import { publishWorkspaceBytesCas, readBytesWithHash, sha256Text } from "../r2-cas.js";
import { VirtualCliDispatcher } from "../virtual-cli.js";
import { createVaultProxy } from "../vault-proxy.js";
import { checkSsrf, inspectMutation } from "@naelao/security";
import { createShellEgress } from "../shell-egress.js";
import { auditedShellEgress } from "../action-audit.js";
import { CLOUD_COMPUTER_OFF, isDeclaredNativeCommand, isContainerShellWord } from "../execution-ladder.js";
import { assertWorkspaceFileAllowed, normalizeWorkspacePath } from "../workspace-paths.js";
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
import type { MarkdownFetchResult } from "../virtual-cli.js";
import { traced } from "@naelao/tracing";

/** Validate and bound the internal Knowledge worker response before exposing it to the CLI. */
export async function readMarkdownFetchResponse(response: Response, fallbackUrl: string): Promise<MarkdownFetchResult> {
  const payload = await readBoundedResponseJson<Record<string, unknown>>(response, 1024 * 1024);
  if (!response.ok) {
    const message = typeof payload.message === "string" ? payload.message.slice(0, 300) : "request rejected";
    throw new Error(`fetch-md request failed (${response.status}): ${message}`);
  }
  if (typeof payload.url !== "string" || payload.url.length > 2_048
    || !Number.isInteger(payload.status) || Number(payload.status) < 100 || Number(payload.status) > 599
    || typeof payload.content !== "string"
    || new TextEncoder().encode(payload.content).byteLength > 100_000
    || payload.content_type !== undefined && (typeof payload.content_type !== "string" || payload.content_type.length > 512)
    || payload.format !== undefined && payload.format !== "markdown" && payload.format !== "source"
    || payload.truncated !== undefined && typeof payload.truncated !== "boolean") {
    throw new Error("fetch-md response shape is invalid");
  }
  return {
    url: payload.url || fallbackUrl,
    status: Number(payload.status),
    content: payload.content,
    ...(typeof payload.content_type === "string" ? { content_type: payload.content_type } : {}),
    ...(payload.format === "markdown" || payload.format === "source" ? { format: payload.format } : {}),
    ...(payload.truncated === true ? { truncated: true } : {}),
  };
}

/**
 * D08.8.5: canonical key for a pip dependency set. Same requirements in any order, with different
 * name spellings (PEP 503), equivalent release numbers (PEP 440: "2.31" == "2.31.0"), extras order,
 * whitespace or specifier order, yield the same key; any other difference yields a different key.
 * Embedded verbatim in PYTHON_HARNESS (it needs only `createHash`) and tested by evaluating this source.
 */
export const PIP_VENV_KEY_SOURCE = `
function pipNormaliseVersion(version) {
  const lower = version.toLowerCase().replace(/^v/, "");
  const match = /^(\\d+(?:\\.\\d+)*)(.*)$/.exec(lower);
  if (!match) return lower;
  const release = match[1].split(".").map((part) => String(Number(part)));
  while (release.length > 1 && release[release.length - 1] === "0") release.pop();
  return release.join(".") + match[2];
}
function pipCanonicalRequirement(raw) {
  const text = String(raw).trim();
  const match = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\\s*(\\[[^\\]]*\\])?\\s*(.*)$/.exec(text);
  if (!match) return text.replace(/\\s+/g, "");
  const name = match[1].toLowerCase().replace(/[-_.]+/g, "-");
  const extras = match[2]
    ? "[" + [...new Set(match[2].slice(1, -1).split(",").map((extra) => extra.trim().toLowerCase().replace(/[-_.]+/g, "-")).filter(Boolean))].sort().join(",") + "]"
    : "";
  let rest = match[3].replace(/\\s+/g, "");
  if (rest.startsWith("@")) return name + extras + rest;
  let markers = "";
  const semicolon = rest.indexOf(";");
  if (semicolon >= 0) { markers = rest.slice(semicolon); rest = rest.slice(0, semicolon); }
  const clauses = rest.split(",").filter(Boolean).map((clause) => {
    const parts = /^(===|==|!=|~=|>=|<=|>|<)?(.*)$/.exec(clause);
    const operator = parts[1] || "";
    const version = parts[2];
    return operator + (version.includes("*") ? version.toLowerCase() : pipNormaliseVersion(version));
  }).sort();
  return name + extras + clauses.join(",") + markers;
}
function pipVenvKey(deps) {
  const canonical = [...new Set(deps.map(pipCanonicalRequirement))].sort();
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 32);
}
`;

const PYTHON_HARNESS = `
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
${PIP_VENV_KEY_SOURCE}
export async function run(args, ctx) {
  const code = args.code;
  if (!code || typeof code !== "string") throw new Error("code is required");
  const timeoutMs = (Number(args.timeout) || 30) * 1000;
  const deps = Array.isArray(args.install_deps) ? args.install_deps.map(String) : [];
  let python = "python3";
  if (deps.length > 0) {
    // D08.8.5: one venv per dependency key per container; a completed install is reused, never reinstalled.
    const venv = join(tmpdir(), "naelao-pip-venv", pipVenvKey(deps));
    python = join(venv, "bin", "python3");
    if (!existsSync(join(venv, ".installed"))) {
      try {
        // Installing takes longer than running, so it has its own limit.
        execFileSync("python3", ["-m", "venv", venv], { timeout: 120000, encoding: "utf8" });
        execFileSync(join(venv, "bin", "pip"), ["install", "--quiet", ...deps], { timeout: 120000, encoding: "utf8" });
        writeFileSync(join(venv, ".installed"), "", "utf8");
      } catch (error) {
        rmSync(venv, { recursive: true, force: true });
        throw error;
      }
    }
  }
  const dir = mkdtempSync(join(tmpdir(), "py-"));
  const file = join(dir, "script.py");
  writeFileSync(file, code, "utf8");
  // §A1.17 Phase K: run with cwd = the project's synced /workspace (ctx.workspaceDir) so a
  // Python script's relative file I/O reads/writes the same persistent, project-shared
  // filesystem BASH_HARNESS below already assumed — matches its existing cwd convention.
  const stdout = execFileSync(python, [file], { timeout: timeoutMs, encoding: "utf8", cwd: (ctx && ctx.workspaceDir) || "/workspace" });
  return { stdout };
}
`;

const LSP_SOURCE = /\.(?:[cm]?[jt]sx?|py)$/i;
async function runLspCommand(argv: string[], ctx: PrebuiltOpContext): Promise<{ exit_code: number; stdout: string; stderr?: string }> {
  if (!ctx.env.projectId) throw new Error("lsp_requires_project_workspace");
  if (!ctx.env.agentsWorker || !ctx.env.platformSecret) throw new Error("lsp_project_daemon_unavailable");
  const [action, ...args] = argv;
  let tool: string, toolArgs: Record<string, unknown>;
  if (action === "index") {
    const listed = await virtualFsList(ctx.env);
    const selected = args.length ? args.map(path => {
      const normalized = assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, path);
      const entry = listed.find(item => item.path === normalized);
      if (!entry) throw new Error(`lsp_file_not_found:${normalized}`);
      return entry;
    }) : listed.filter(item => LSP_SOURCE.test(item.path) && !/(?:^|\/)(?:node_modules|\.git|dist|build)(?:\/|$)/.test(item.path));
    const sourceFiles = selected.filter(item => LSP_SOURCE.test(item.path));
    if (args.length && sourceFiles.length !== selected.length) throw new Error("lsp_unsupported_source_path: index only TypeScript, JavaScript, or Python files");
    if (sourceFiles.length > 200) throw new Error("lsp_index_limit: choose explicit source paths (200 files maximum)");
    const sources: Array<{ path: string; content: string }> = [];
    let totalBytes = 0;
    for (const entry of sourceFiles) {
      const path = assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, entry.path);
      if (entry.size > 512_000) {
        if (args.length) throw new Error(`lsp_file_too_large:${entry.path}:maximum 512KB`);
        continue;
      }
      const file = await readBytesWithHash(ctx.env.workspaceBucket ?? ctx.env.scriptsBucket, `${workspacePrefix(ctx.env)}${path}`);
      if (!file) continue;
      totalBytes += file.bytes.byteLength;
      if (totalBytes > 2_000_000) throw new Error("lsp_index_limit: select fewer files (2MB total per index request)");
      sources.push({ path, content: new TextDecoder().decode(file.bytes) });
    }
    tool = "index"; toolArgs = { files: sources, replace: args.length === 0 };
  } else if (action === "find-refs" && args.length === 1) { tool = "references"; toolArgs = { term: args[0] }; }
  else if (action === "find-symbol" && args.length === 1) { tool = "query"; toolArgs = { term: args[0] }; }
  else if (action === "get-signatures" && args.length === 1) { tool = "symbols"; toolArgs = { path: assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, args[0]!) }; }
  else if (action === "status" && args.length === 0) { tool = "status"; toolArgs = {}; }
  else throw new Error("usage: lsp index [path ...] | find-refs <name> | find-symbol <name> | get-signatures <path> | status");

  const token = await mintInternalToken(ctx.env.platformSecret, ctx.env.tenantId);
  const path = `/spaces/${encodeURIComponent(ctx.env.spaceId)}/projects/${encodeURIComponent(ctx.env.projectId)}/daemons/tree-sitter/mcp`;
  const response = await traced(ctx.env.agentsWorker).fetch(await signInternalRequest(new Request(`http://agents-worker${path}`, {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": ctx.env.tenantId, "x-naelao-internal-token": token },
    body: JSON.stringify({ jsonrpc: "2.0", id: "lsp", method: tool === "index" ? "tools/call" : "tools/call", params: { name: `daemon_tree-sitter_${tool}`, arguments: toolArgs } }),
  }), ctx.env.platformSecret));
  const payload = await response.json() as { error?: { message?: string }; result?: { structuredContent?: unknown; content?: Array<{ text?: string }> } };
  if (!response.ok || payload.error) throw new Error(`lsp_${tool}_failed:${payload.error?.message ?? response.status}`);
  const data = payload.result?.structuredContent ?? payload.result?.content?.[0]?.text ?? null;
  return { exit_code: 0, stdout: typeof data === "string" ? data : JSON.stringify(data, null, 2) };
}

export const BASH_HARNESS = `
import { exec } from "node:child_process";

export async function run(args, ctx) {
  const commands = args.commands || args.command || args.cmd;
  if (!commands || typeof commands !== "string") throw new Error("commands is required");
  const timeoutMs = (Number(args.timeout) || 30) * 1000;
  const cwd = args.working_dir || (ctx && ctx.workspaceDir) || "/workspace";

  try {
    const child = exec(commands, {
      cwd,
      timeout: timeoutMs,
      encoding: "utf8",
      shell: "/bin/bash",
      maxBuffer: 2 * 1024 * 1024,
    });
    child.stdout?.on("data", chunk => process.stdout.write(chunk));
    child.stderr?.on("data", chunk => process.stderr.write(chunk));
    const { stdout, stderr } = await new Promise((resolve, reject) => {
      // Observe streams live and retain the complete bounded terminal result.
      let stdout = "", stderr = "";
      child.stdout?.on("data", chunk => { stdout += chunk; });
      child.stderr?.on("data", chunk => { stderr += chunk; });
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve({ stdout, stderr }) : reject(Object.assign(new Error("Command failed"), { code, stdout, stderr })));
    });
    const cleanOut = (stdout || "").trim();
    const tailStderr = value => String(value || "").split(/\\r?\\n/).slice(-15).join("\\n");
    // A genuinely silent success (no stdout, no stderr) — give the model something to read
    // rather than an empty string that reads as "did this even run?".
    if (!cleanOut && !stderr) {
      return { exit_code: 0, stdout: "(command produced no output — exit code 0)" };
    }
    return { exit_code: 0, stdout: cleanOut, stderr: tailStderr(stderr).trim() };
  } catch (err) {
    // Deliberately still THROWS (never returns normally) — see this file's own header on why a
    // failed command must resolve to ok:false at the ScriptToolSurface level, not a normally-
    // returned "failure-shaped" object the outer wrapper would read as a success.
    const stderrText = String((err && (err.stderr || err.message)) || "Command failed").split(/\\r?\\n/).slice(-15).join("\\n");
    const fullLog = String(err && err.stdout || "") + "\\n" + stderrText;
    const exitCode = (err && err.code) || 1;
    throw new Error(\`Command failed with exit code \${exitCode}:\\n\${fullLog}\`);
  }
}
`;

const MAX_TIER_ONE_ENV_ENTRIES = 64;
const MAX_TIER_ONE_ENV_VALUE_CHARS = 2048;
const MAX_TIER_ONE_ENV_TOTAL_CHARS = 8192;

function boundedTierOneEnvironment(value: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  let total = 0;
  for (const [name, content] of Object.entries(value)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || typeof content !== "string" || content.length > MAX_TIER_ONE_ENV_VALUE_CHARS) continue;
    if (Object.keys(result).length >= MAX_TIER_ONE_ENV_ENTRIES || total + content.length > MAX_TIER_ONE_ENV_TOTAL_CHARS) break;
    result[name] = content;
    total += content.length;
  }
  return result;
}

function resolveTierOneShellCwd(value: string, current: string, scope: readonly string[] | undefined): string {
  const requested = value === "/workspace" ? "/workspace" : value.startsWith("/") ? value : `${current.replace(/\/$/, "")}/${value}`;
  if (requested === "/workspace") return requested;
  const scoped = assertWorkspaceFileAllowed(scope, normalizeWorkspacePath(requested));
  return `/workspace/${scoped}`;
}

async function runTier(
  ctx: PrebuiltOpContext,
  name: string,
  harness: string,
  tier: ExecutionTier,
  args: Record<string, unknown>,
  sidecar?: import("../container-policy.js").InstalledContainer,
  capabilities?: string[],
  limits?: { wallMs?: number }
): Promise<unknown> {
  if (ctx.env.workspaceFileScope !== undefined && (tier >= 5 || name === "code-exec.execute_python"))
    throw new Error("worker_file_scope_native_execution_unavailable");
  if (!ctx.env.codeRunner) {
    throw new Error(`Tier ${tier} unavailable: no code runner configured in this environment`);
  }
  const result = await ctx.env.codeRunner.run({
    name,
    code: harness,
    tier,
    args,
    spaceId: ctx.env.spaceId,
    agentId: ctx.env.agentId,
    tenantId: ctx.env.tenantId,
    ...(ctx.env.maxTier !== undefined ? { maxTier: ctx.env.maxTier } : {}),
    ...(ctx.env.workspaceBranch ? { workspaceBranch: ctx.env.workspaceBranch } : {}),
    ...(ctx.env.humanInvokerId ? { userId: ctx.env.humanInvokerId } : {}),
    ...(capabilities ? { capabilities } : Array.isArray(args["capabilities"]) ? { capabilities: args["capabilities"].filter((value): value is string => typeof value === "string") } : {}),
    ...(ctx.env.runId ? { runId: ctx.env.runId } : {}),
    ...(ctx.env.taskId ? { taskId: ctx.env.taskId } : {}),
    ...(ctx.env.projectId ? { projectId: ctx.env.projectId } : {}),
    ...(ctx.env.onToolOutput ? { onOutput: ctx.env.onToolOutput } : {}),
    ...(ctx.env.executionSignal ? { signal: ctx.env.executionSignal } : {}),
    ...(name === "code-exec.execute_python" ? { language: "python" as const, limits: { wallMs: Number(args["timeout"] ?? 30) * 1000 } } : {}),
    ...(limits ? { limits } : {}),
    ...(sidecar ? ctx.env.projectId
      ? { projectRuntimeInstallationId: sidecar.installationId }
      : { containerImage: sidecar.contract.image, installationId: sidecar.installationId } : {}),
  });
  if (!result.ok) throw Object.assign(new Error(result.error ?? `${name} failed`), { capability_error: result.capability_error, runtime_receipt: result.runtime_receipt });
  return result.output && typeof result.output === "object" && !Array.isArray(result.output)
    ? { ...(result.output as Record<string, unknown>), actual_tier: result.actual_tier, engine: result.engine, runtime_receipt: result.runtime_receipt }
    : { result: result.output, actual_tier: result.actual_tier, engine: result.engine, runtime_receipt: result.runtime_receipt };
}

/** Spec P29.02 where a shell address is finally sent, so one built at run time is judged too. */
async function assertMayOpen(ctx: PrebuiltOpContext, url: string): Promise<void> {
  const state = ctx.env.webAddresses;
  if (!state?.outside || !state.holdsPrivate) return;
  if (!mayOpen(state, url, (await ctx.env.loadEgressPolicy?.())?.allowedHosts ?? [])) throw new Error(MADE_UP_REFUSAL);
}

/** Addresses a server itself wrote (a page's links, a redirect) count as found. */
async function noteShellResponse(ctx: PrebuiltOpContext, url: string, response: Response): Promise<void> {
  const state = ctx.env.webAddresses;
  if (!state) return;
  const moved = response.headers.get("location");
  if (moved) noteResult(state, "fetch_page", { url }, new URL(moved, url).href);
  if (/^(?:text\/|application\/(?:json|xml|[\w.]+\+(?:json|xml)))/i.test(response.headers.get("content-type") ?? "")) {
    noteResult(state, "fetch_page", { url }, (await response.clone().text()).slice(0, 200_000));
  }
}

/** `curl` egress for the just-bash shell: public http(s) only, DNS-verified per hop (redirects come back here). */
export async function shellEgress(request: Request): Promise<Response> {
  const verdict = await checkSsrf(request.url);
  if (verdict.blocked) throw new Error(`curl: destination blocked (${verdict.reason ?? "policy"})`);
  // No pinned connector is configured for this run, so the request is refused rather than sent unpinned (D14-04).
  throw new Error("curl: egress unavailable (no pinned connector configured)");
}

const ISOLATE_IO_BYTES = 1_048_576;
const asRunResult = (value: unknown): RuntimeRunResult => {
  const out = (value ?? {}) as { exit_code?: unknown; stdout?: unknown; stderr?: unknown; files?: unknown };
  return { exit_code: Number(out.exit_code ?? 0), stdout: String(out.stdout ?? ""), stderr: String(out.stderr ?? ""),
    ...(out.files && typeof out.files === "object" ? { files: out.files as Record<string, string | null> } : {}) };
};

/**
 * Host commands for the just-bash shell: python3/python/pip and node/js-exec through the runtime router (fresh V8
 * isolate first, the project container when the script needs packages/native code or the isolate fails for a
 * platform reason), and sqlite3 on Durable Object SQLite. The model never picks a tier.
 */
// The cloud computer has its own disk, so a script that moves there carries its files in the
// command. One shell argument holds 128 KB; stay well under it.
const CARRIED_BYTES = 90_000;
function carryFiles(files: Record<string, string>): string {
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
  let prefix = "";
  // The script's own temporary files first: without them nothing can run.
  for (const [path, contents] of Object.entries(files).sort(([a]) => (a.includes("/.naelao/tmp/") ? -1 : 1))) {
    const temporary = path.includes("/.naelao/tmp/");
    let binary = "";
    for (const byte of new TextEncoder().encode(contents)) binary += String.fromCharCode(byte);
    const write = `mkdir -p ${quote(path.slice(0, path.lastIndexOf("/")) || "/")} && echo ${btoa(binary)} | base64 -d > ${quote(path)}`;
    // A file already on that computer is newer than the saved copy, so it is left alone.
    const step = temporary ? `{ ${write}; } && ` : `{ [ -e ${quote(path)} ] || { ${write}; }; } && `;
    if (prefix.length + step.length > CARRIED_BYTES) {
      if (temporary) throw new Error("This script is too large to move to the cloud computer. Save it as a file there and run that file.");
      continue;
    }
    prefix += step;
  }
  return prefix;
}

/** `moved` is called when part of a script leaves the quick sandbox for the cloud computer. */
function shellExtensions(ctx: PrebuiltOpContext, moved: () => void, readsOnly: boolean): JustBashExtensionCommands {
  return (define, markExternal, flush) => {
    const commands = [];
    const runner = ctx.env.codeRunner;
    // python3/node run in a V8 isolate that exchanges files only through this shell's filesystem,
    // which enforces a worker's file boundary on every read and write, so file-scoped workers get
    // them too (they used to hit command_not_available:python3). The project container is not
    // boundary-checked, so it stays off for them.
    if (runner) {
      // A command held to reading keeps python3 and node: their isolate has no network and no platform calls.
      const containerAllowed = !readsOnly && ctx.env.workspaceFileScope === undefined && !ctx.env.groupWorkspaceId && (ctx.env.maxTier === undefined || ctx.env.maxTier >= 6);
      commands.push(...createRuntimeCommands(define, {
        isolate: async (req) => {
          const result = await runner.run({
            name: req.language === "python" ? "code-exec.shell_python" : "code-exec.shell_node",
            code: req.language === "python" ? "" : buildJsShellHarness(req.code, ISOLATE_IO_BYTES, req.modules ?? {}),
            tier: 2, language: req.language,
            ...(req.language === "python" ? { pythonHarness: buildPythonShellHarness(ISOLATE_IO_BYTES) } : {}),
            args: { ...(req.language === "python" ? { code: req.code } : {}), stdin: req.stdin, argv: req.argv, files: req.files, cwd: req.cwd },
            limits: { wallMs: 30_000, inputBytes: ISOLATE_IO_BYTES, outputBytes: ISOLATE_IO_BYTES },
            spaceId: ctx.env.spaceId, agentId: ctx.env.agentId, tenantId: ctx.env.tenantId,
            ...(ctx.env.maxTier !== undefined ? { maxTier: ctx.env.maxTier } : {}),
            ...(ctx.env.humanInvokerId ? { userId: ctx.env.humanInvokerId } : {}),
            ...(ctx.env.runId ? { runId: ctx.env.runId } : {}),
            ...(ctx.env.taskId ? { taskId: ctx.env.taskId } : {}),
            ...(ctx.env.projectId ? { projectId: ctx.env.projectId } : {}),
            ...(ctx.env.executionSignal ? { signal: ctx.env.executionSignal } : {}),
          });
          // Platform error codes go to stderr so the router can decide to escalate.
          return result.ok ? asRunResult(result.output) : { exit_code: 1, stdout: "", stderr: `${result.error ?? "isolate_failed"}\n` };
        },
        ...(containerAllowed ? {
          container: async (req: { command: string; files: Record<string, string> }) => {
            markExternal();
            await flush();
            moved();
            try {
              const result = asRunResult(await runTier(ctx, "code-exec.execute_bash", BASH_HARNESS, 6, { commands: carryFiles(req.files) + req.command, timeout: 120 }));
              // The container harness trims output; restore the trailing newline a real process prints.
              if (result.stdout && !result.stdout.endsWith("\n")) result.stdout += "\n";
              if (result.stderr && !result.stderr.endsWith("\n")) result.stderr += "\n";
              return result;
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              const code = /exit code (\d+)/.exec(message);
              return { exit_code: code ? Number(code[1]) : 1, stdout: "", stderr: `${message}\n` };
            }
          },
        } : {}),
      }));
    }
    const namespace = ctx.env.shellSqlite;
    if (namespace && !readsOnly) {
      const scope = `${ctx.env.tenantId}:${ctx.env.projectId ? `project:${ctx.env.projectId}` : `space:${ctx.env.spaceId}`}`;
      commands.push(createSqlite3Command(define, (dbPath) => {
        markExternal();
        const stub = namespace.get(namespace.idFromName(`${scope}:${dbPath}`)) as unknown as Sqlite3Backend;
        return { exec: (input) => stub.exec(input), drop: () => stub.drop!() };
      }));
    }
    return commands;
  };
}

const APP_LOOP_SECONDS = 300;
const ADVISE_AFTER = 8;
const LOOPS = /(^|[;&|\n]|\bdo\b)\s*(for|while|until)\s|\bxargs\b/;

async function runBash(
  args: Record<string, unknown>,
  ctx: PrebuiltOpContext
): Promise<unknown> {
  const command = String(
    args["commands"] ?? args["command"] ?? args["cmd"] ?? ""
  ).trim();
  if (!command) throw new Error("commands is required");
  // Let run without asking because it only reads connected apps: held to that here, whatever it computes.
  const readsOnly = ctx.env.readsOnlyShellCommands?.has(command) === true;
  // A web lookup in a held command goes only where the command says in plain words, never with what it read.
  const written = readsOnly ? writtenCommands(command) : undefined;
  const notShown = () => new Error("This send was not shown in what was approved. Run each send as its own command, written out in full (no variables, substitutions or loops), which asks the person.");
  const refused = () => new Error("This command ran without approval, so it may only read. Do anything else as its own mcp.call or command, which asks the person.");
  // just-bash parses heredocs and command substitution itself, so with the flag on the legacy admission
  // parse (which rejects both) only runs if the script has to leave Tier 1.
  const useJustBash = justBashEnabled(ctx.env.justBashEnabled);
  if (readsOnly && !useJustBash) throw refused();
  const shellRunState = ctx.env.runId && ctx.env.tierOneShellState?.runId === ctx.env.runId
    ? ctx.env.tierOneShellState
    : undefined;
  const shellCwd = resolveTierOneShellCwd(
    typeof args["working_dir"] === "string" ? args["working_dir"] : shellRunState?.cwd ?? "/workspace",
    shellRunState?.cwd ?? "/workspace",
    ctx.env.workspaceFileScope,
  );
  const earlyShell = useJustBash ? undefined : parseAdmittedShell(command);
  await inspectMutation(command, {
    kind: "shell",
    ...(ctx.env.mutationGrant ? { token: ctx.env.mutationGrant } : {}),
    secret: ctx.env.platformSecret ?? "",
    resourceId: ctx.env.projectId ?? ctx.env.spaceId,
  });
  const bucket = ctx.env.workspaceBucket ?? ctx.env.scriptsBucket;
  const prefix = workspacePrefix(ctx.env);
  const observed = new Map<string, string | null>();
  let actualTier: ExecutionTier = 1;
  let singleAppCalls = 0;
  if (useJustBash || canRunVirtually(command, (name) => ctx.commands?.has(name) ?? false)) {
    const cli =(ctx.env.credentialsWorker || ctx.env.knowledgeWorker) && ctx.env.platformSecret
      ? new VirtualCliDispatcher({
          ...(ctx.env.credentialsWorker ? { vault: createVaultProxy({ credentialsWorker: ctx.env.credentialsWorker, platformSecret: ctx.env.platformSecret, tenantId: ctx.env.tenantId, spaceId: ctx.env.spaceId, agentId: ctx.env.agentId, ...(ctx.env.projectId ? { projectId: ctx.env.projectId } : {}), ...(ctx.env.userId ? { userId: ctx.env.userId } : {}), ...(ctx.env.runId ? { runId: ctx.env.runId } : {}), ...(ctx.env.taskId ? { taskId: ctx.env.taskId } : {}) }) } : {}),
          tenantId: ctx.env.tenantId,
          spaceId: ctx.env.spaceId,
          ...(ctx.env.projectId ? { projectId: ctx.env.projectId } : {}),
          fetchMarkdown: async (url) => {
            if (!ctx.env.knowledgeWorker) throw new Error("fetch-md unavailable: knowledge worker is not configured");
            await assertMayOpen(ctx, url);
            const token = await mintInternalToken(ctx.env.platformSecret!, ctx.env.tenantId);
            const response = await traced(ctx.env.knowledgeWorker).fetch(await signInternalRequest(new Request("http://knowledge-worker/internal/web-search/fetch", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-naelao-tenant-id": ctx.env.tenantId,
                "x-naelao-space-id": ctx.env.spaceId,
                "x-naelao-internal-token": token,
              },
              body: JSON.stringify({ url, format: "markdown" }),
            }), ctx.env.platformSecret!));
            return readMarkdownFetchResponse(response, url);
          },
        })
      : undefined;
    const fileCallbacks = {
      read: async (path: string) => {
        const scopedPath = assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, path);
        const value = await readBytesWithHash(bucket, `${prefix}${scopedPath}`);
        // A script that reads a file holds private data from this moment, for what it sends next.
        if (value && ctx.env.webAddresses) ctx.env.webAddresses.holdsPrivate = true;
        observed.set(scopedPath, value?.hash ?? null);
        return value ? new TextDecoder().decode(value.bytes) : undefined;
      },
      readBytes: async (path: string) => {
        const scopedPath = assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, path);
        const value = await readBytesWithHash(bucket, `${prefix}${scopedPath}`);
        if (value && ctx.env.webAddresses) ctx.env.webAddresses.holdsPrivate = true;
        observed.set(scopedPath, value?.hash ?? null);
        return value?.bytes;
      },
      writeBytes: async (path: string, contents: Uint8Array) => {
        const scopedPath = assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, path);
        if (!observed.has(scopedPath)) observed.set(scopedPath, (await readBytesWithHash(bucket, `${prefix}${scopedPath}`))?.hash ?? null);
        const { hash } = await publishWorkspaceBytesCas(ctx.env, bucket, `${prefix}${scopedPath}`, contents, observed.get(scopedPath)!);
        await ctx.env.onWorkspaceChange?.({ path: scopedPath, operation: "write" });
        observed.set(scopedPath, hash);
      },
      list: async () => (await virtualFsList(ctx.env)).map((entry) => entry.path),
      write: async (path: string, contents: string) => {
        const scopedPath = assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, path);
        if (!observed.has(scopedPath)) observed.set(scopedPath, (await readBytesWithHash(bucket, `${prefix}${scopedPath}`))?.hash ?? null);
        await virtualFsWrite(ctx.env, scopedPath, contents, observed.get(scopedPath)!);
        observed.set(scopedPath, await sha256Text(contents));
      },
      remove: async (path: string) => {
        const scopedPath = assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, path);
        if (!observed.has(scopedPath)) observed.set(scopedPath, (await readBytesWithHash(bucket, `${prefix}${scopedPath}`))?.hash ?? null);
        await virtualFsDelete(ctx.env, scopedPath, observed.get(scopedPath)!);
        observed.set(scopedPath, null);
      },
    };
    const shellOptions: NonNullable<Parameters<typeof executeVirtualPosix>[2]> = {
      ...(shellRunState ? { environment: shellRunState.environment } : {}),
      ...(cli && !readsOnly ? { cli } : {}),
      ...(ctx.authorizeShell ? { authorize: ctx.authorizeShell } : {}),
      // A call to a connected app takes a second or two, so a loop of 100 does not fit in the usual limit: the bot
      // cut its work into pieces and paid a model call for each. Waiting on the app costs no computing time.
      deadline: Date.now() + (command.includes("naelao op mcp.call") ? APP_LOOP_SECONDS
        : Math.max(1, Math.min(120, Number(args["timeout"]) || 30))) * 1000,
      maxOutputBytes: 65_536,
      resolve: async (words, stdin, execution) => {
        if (execution.signal.aborted) throw new Error("shell_cancelled");
        const dispatch = interceptPlatformWords(words);
        // Indexing sends workspace files to the project's code service, so a held script does not get it.
        if (dispatch?.operation === "lsp.command" && !readsOnly) return await runLspCommand(dispatch.params.argv as string[], ctx);
        const registered = ctx.commands?.get(words[0] ?? "");
        if (registered && words.includes("--help")) return { exit_code: 0, stdout: registered.usage };
        if (readsOnly) {
          const wanted = dispatch?.operation ?? registered?.operation ?? "";
          if (ctx.env.heldShellMayRun?.(wanted) === false
            || !(wanted === "mcp.call" ? await isReadOnlyAppCall(ctx.env, dispatch?.params ?? {}) : isLookup(wanted))
            || isWebLookup(wanted) && !written!.take(words, wanted)) throw refused();
        }
        if (!dispatch && !registered) {
          if (ctx.env.shellMaySend && isSend(words, undefined, {}) && !await ctx.env.shellMaySend(words, undefined, {})) throw notShown();
          return null;
        }
        const operation = dispatch?.operation ?? registered!.operation;
        const declaredTier = ctx.commands?.get(operation)?.requiresTier ?? registered?.requiresTier ?? 1;
        actualTier = Math.max(actualTier, declaredTier) as ExecutionTier;
        if (operation === "Bash" || operation === "code.execute_bash") throw new Error("recursive_shell_command");
        let parameters: Record<string, unknown> = { argv: words.slice(1), stdin };
        const paramsAt = words.indexOf("--params");
        if (paramsAt >= 0) {
          const parsed = JSON.parse(words[paramsAt + 1] ?? "null") as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("--params requires a JSON object");
          parameters = parsed as Record<string, unknown>;
        }
        const asked = dispatch?.params ?? parameters;
        if (ctx.env.shellMaySend && isSend(words, operation, asked) && !await ctx.env.shellMaySend(words, operation, asked)) throw notShown();
        const single = operation === "mcp.call" && !asked["params_list"];
        if (single) singleAppCalls++;
        let value = await ctx.run(operation, asked);
        // In a loop, or from the third call of a command, the lookup is a repeated one.
        if (single && asked["full"] !== true && (LOOPS.test(command) || singleAppCalls > 2)) value = shortCall(value);
        return { exit_code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value),
          ...(operation === "delegate_to_space_worker" || operation === "thread.delegate" ? { events: [{ type: "worker" as const, name: operation, data: value }] } : {}),
        };
      },
    };
    let result: { exit_code: number; stdout: string; stderr?: string; events?: unknown[] } | null = null;
    let shell: "just-bash" | undefined;
    let onCloudComputer = false;
    // Said where the bot reads it, once a command shows it is repeating: instructions up front did not take.
    const withAdvice = (stderr: string | undefined) => singleAppCalls < ADVISE_AFTER ? stderr
      : `${stderr ?? ""}naelao: ${singleAppCalls} single app calls. For more lookups with one tool use one mcp.call with params_list (up to 100, no loop).\n`;
    if (useJustBash) {
      // null = the script needs something just-bash does not have (python, git, npm, native tools...):
      // fall through to the legacy path and then the container tiers, exactly as with the flag off.
      result = await executeJustBash(command, fileCallbacks, {
        ...shellOptions,
        cwd: shellCwd,
        ...(shellRunState && !readsOnly ? { onState: state => {
          shellRunState.cwd = resolveTierOneShellCwd(state.cwd, shellCwd, ctx.env.workspaceFileScope);
          shellRunState.environment = boundedTierOneEnvironment(state.environment);
        } } : {}),
        isPlatformCommand: (name) => ctx.commands?.has(name) ?? false,
        guard: async (path) => { assertWorkspaceFileAllowed(ctx.env.workspaceFileScope, path); },
        ...(ctx.env.airGappedOnly || readsOnly ? {} : { egress: auditedShellEgress(ctx.env, ctx.env.egressConnector ? async (request: Request) => {
          const space = await ctx.env.loadEgressPolicy?.();
          await assertMayOpen(ctx, request.url);
          const response = await createShellEgress({ connector: ctx.env.egressConnector!, policy: {
            allowedHosts: [...(space?.allowedHosts ?? []), ...(ctx.env.approvedEgressHosts ?? [])],
            ...(space?.allowHttp ? { allowHttp: true } : {}),
          } })(request);
          await noteShellResponse(ctx, request.url, response);
          return response;
        } : shellEgress) }),
        extensions: shellExtensions(ctx, () => { onCloudComputer = true; }, readsOnly),
        onFallback: (reason) => console.warn(`[shell] just-bash fallback reason=${reason.split(":")[0]} runner=${Boolean(ctx.env.codeRunner)} scope=${ctx.env.workspaceFileScope !== undefined} sqlite=${Boolean(ctx.env.shellSqlite)}`),
      });
      if (result) shell = "just-bash";
    }
    // Never on to the older shell or a container, which do not hold a script to reading.
    if (readsOnly && !result) throw refused();
    if (!result && canRunVirtually(command, (name) => ctx.commands?.has(name) ?? false)) {
      result = await executeVirtualPosix(command, fileCallbacks, shellOptions);
    }
    // The older shell and containers read files where they cannot be seen.
    if (shell !== "just-bash" && ctx.env.webAddresses) ctx.env.webAddresses.holdsPrivate = true;
    if (result) {
      if (result.exit_code !== 0)
        throw new Error(withAdvice(result.stderr) ?? "virtual command failed");
      const stderr = withAdvice(result.stderr);
      return { ...result, ...(stderr ? { stderr } : {}), virtual: true, ...(shell ? { shell } : {}), actual_tier: onCloudComputer ? 6 : actualTier, engine: !onCloudComputer && actualTier === 1 ? "sqlite_fs" : undefined };
    }
  }

  // /.avos is deliberately a sibling namespace in R2, never under the deliverable prefix.
  const admittedShell = earlyShell ?? parseAdmittedShell(command);
  const parsedShell = admittedShell;
  const first = parsedShell[0]?.commands[0]?.argv[0];
  if (parsedShell.length === 1 && parsedShell[0]!.commands.length === 1 && !parsedShell[0]!.commands[0]!.redirects.length && first && /^[a-zA-Z][\w-]*$/.test(first)) {
    if (ctx.authorizeShell && !await ctx.authorizeShell({ kind: "command", name: first })) throw new Error(`shell_permission_denied:${first}`);
    const avosPrefix = machinePrefix(ctx.env);
    const module = await bucket.get(`${avosPrefix}bin/${first}.ts`);
    if (module) {
      if (!ctx.env.codeRunner)
        throw new Error("Tier 2 unavailable: no code runner configured");
      const source = await module.text();
      // Revalidate durable source on every load so restarts and out-of-band writes cannot bypass
      // the JIT compiler's safety contract.
      VirtualCliDispatcher.validateSynthesized(first, source);
      return runTier(ctx, `avos-bin.${first}`, source, 2, {
        argv: parseCliWords(command).slice(1),
      }, undefined, VirtualCliDispatcher.synthesizedCapabilities(source));
    }
  }
  const stages = admittedShell.flatMap((pipeline) => pipeline.commands);
  if (stages.length && admittedShell.length === 1 && ctx.env.resolveContainerCommand
    && stages.every(stage => !stage.redirects.length && !Object.keys(stage.environment).length)) {
    // A whole single-pipeline command may use one installed specialist image only when every
    // executable is declared by that exact installation. Never splice commands from different
    // images or combine a sidecar binary with an assumed base-image command.
    const resolved = await Promise.all(stages.map(stage => ctx.env.resolveContainerCommand!(stage.argv[0] ?? "")));
    const sidecar = resolved[0];
    if (sidecar && resolved.every(item => item?.installationId === sidecar.installationId
      && item.contract.image === sidecar.contract.image)) {
      if (ctx.env.maxTier !== undefined && ctx.env.maxTier < 6) throw new Error(`${CLOUD_COMPUTER_OFF} (container_execution_ceiling_exceeded: execution ceiling (${ctx.env.maxTier}))`);
      const commandLines: string[] = [];
      for (let index = 0; index < stages.length; index++) {
        const stage = stages[index]!;
        const name = stage.argv[0] ?? "";
        if (ctx.authorizeShell && !await ctx.authorizeShell({ kind: "command", name })) throw new Error("shell_permission_denied:" + name);
        const binary = name.includes("/") ? name.split("/").at(-1)! : name;
        commandLines.push([binary, ...stage.argv.slice(1)].map(word => "'" + word.replaceAll("'", "'\\''") + "'").join(" "));
      }
      const resolvedCommand = commandLines.join(" | ");
      return runTier(ctx, "container.extension_binary", BASH_HARNESS, 6, { ...args, commands: resolvedCommand }, sidecar);
    }
  }
  if (!stages.length) {
    const error = new Error("shell_capability_unavailable: no executable command was resolved");
    throw Object.assign(error, { capability_error: { code: "shell_capability_unavailable", required_tier: 6 as const } });
  }
  const unsupported = stages.find(({ argv }) => !isDeclaredNativeCommand(argv[0] ?? "") && !isContainerShellWord(argv[0] ?? ""));
  if (unsupported) {
    const capability = unsupported.argv[0] ?? "unknown";
    const mixedRuntime = stages.length > 1;
    const code = mixedRuntime ? "shell_capability_union_unsupported" : "shell_capability_unavailable";
    const detail = mixedRuntime
      ? `The complete command also requires '${capability}', which cannot run inside the selected native runtime. Run it as an explicit specialist workflow with declared artifact inputs and outputs.`
      : `No approved runtime provides '${capability}'. Run runtime find ${capability} to discover an approved runtime, or tools.search for an existing capability. Installation requires explicit human approval.`;
    throw Object.assign(new Error(detail), { capability_error: { code, capability, required_tier: 6 as const } });
  }
  for (const stage of stages) if (ctx.authorizeShell && !await ctx.authorizeShell({ kind: "command", name: stage.argv[0]! })) throw new Error(`shell_permission_denied:${stage.argv[0]}`);
  if (ctx.env.maxTier !== undefined && ctx.env.maxTier < 6) {
    throw new Error(`${CLOUD_COMPUTER_OFF} (container_execution_ceiling_exceeded: execution ceiling (${ctx.env.maxTier}))`);
  }
  return runTier(ctx, "code-exec.execute_bash", BASH_HARNESS, 6, args);
}

export const codeExec: PrebuiltScript = {
  name: "code-exec",
  description:
    "Run bounded Python/Wasm or JavaScript without a container; execute virtual Bash commands and authorized native workloads when needed.",
  domain: "container",
  requires_tier: 1,
  paramHints: {
    "code.execute_bash":
      "commands (string, REQUIRED — a bash command line). timeout (number, " +
      "optional seconds, default 30). working_dir (string, optional, default the synced project " +
      "workspace).",
    Bash:
      "Same as code.execute_bash — commands (string, REQUIRED). timeout (number, optional " +
      "seconds). working_dir (string, optional).",
    "code.execute_python":
      "code (string, REQUIRED — a Python script body). input (object, optional — " +
      "available as args in Python). timeout (number, optional seconds, greater than 0 " +
      "and at most 30, default 30). install_deps (string array, optional — PyPI packages; the " +
      "script then runs on the cloud computer, if this bot may use it). Without it, pure " +
      "computation in a fresh Python/Wasm isolate with no project filesystem or network.",
    "app.preview":
      "commands (string, REQUIRED — what starts the app and keeps it running, e.g. npm run dev), port (number, REQUIRED — " +
      "the port it listens on, on all addresses). The person then sees it in the Web preview tab. Use relative links and asset paths.",
    "app.stop": "no parameters — stops the app being shown.",
    "code.run_js":
      "code (string, REQUIRED — an exported async run(args, ctx) module). args (object, optional). " +
      "capabilities (string array, max 64; explicit tool:<operation> names). Naelao agents use the virtual CLI. " +
      "Inside a composed module use ctx.cli.search(query), ctx.cli.help(name), and ctx.cli.run([name, '--params', JSON.stringify(params)]). " +
      "This accepts one registered command, not shell syntax; the host rechecks its capability and authorization. " +
      "Calls pass through the normal host approval, scope, tier, and budget checks. No ambient network or imports.",
  },
  operations: {
    "code.execute_python": (a, c) => {
      if (typeof a["code"] !== "string" || !a["code"].trim()) throw new Error("code is required: provide a non-empty Python script");
      if (a["timeout"] !== undefined && (typeof a["timeout"] !== "number" || !Number.isFinite(a["timeout"]) || a["timeout"] <= 0 || a["timeout"] > 30))
        throw new Error("python_timeout_invalid: timeout must be greater than 0 and at most 30 seconds");
      // D08.8.5: packages are installed only on the cloud computer, which can download them and send
      // nothing out. A shared project's run has no such computer.
      if (Array.isArray(a["install_deps"]) && a["install_deps"].length && c.env.maxTier !== undefined && !c.env.groupWorkspaceId) {
        if (c.env.maxTier < 6) throw new Error(`${CLOUD_COMPUTER_OFF} (container_execution_ceiling_exceeded: execution ceiling (${c.env.maxTier}))`);
        return runTier(c, "code-exec.execute_python_packages", PYTHON_HARNESS, 6, a, undefined, undefined, { wallMs: 180_000 });
      }
      return runTier(c, "code-exec.execute_python", PYTHON_HARNESS, 2, a);
    },
    "code.execute_bash": runBash,
    // Show a running app: it stays up on the project's cloud computer while someone looks at it.
    "app.preview": (a, c) => {
      const commands = a["commands"], port = a["port"];
      if (typeof commands !== "string" || !commands.trim()) throw new Error("commands is required: the command that starts the app");
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 8080) throw new Error("port is required: the app's port, 1024 to 65535, not 8080");
      if (!c.env.projectId || c.env.groupWorkspaceId) throw new Error("An app can be shown only from a project's own chat.");
      if (c.env.maxTier !== undefined && c.env.maxTier < 6) throw new Error(`${CLOUD_COMPUTER_OFF} (container_execution_ceiling_exceeded: execution ceiling (${c.env.maxTier}))`);
      return runTier(c, "app.start", "", 6, { commands, port });
    },
    "app.stop": (_a, c) => runTier(c, "app.stop", "", 6, {}),
    // Same op as code.execute_bash — see RENAMED_OPERATIONS in tool-surface.ts ("bash"/
    // "execute_bash" -> "Bash") and this file's own header.
    Bash: runBash,
    // codemode (spec): JS/TS with no file I/O runs at Tier 2 — the agent supplies its own
    // `run(args, ctx)` module body directly (no fixed harness; this *is* the Tier-2 contract).
    async "code.run_js"(a, c) {
      if (a.capabilities !== undefined && (!Array.isArray(a.capabilities) || a.capabilities.length > 64
        || a.capabilities.some(value => typeof value !== "string" || value.length > 200))) throw new Error("code_capabilities_invalid");
      if (a.timeout !== undefined && (typeof a.timeout !== "number" || !Number.isFinite(a.timeout) || a.timeout <= 0 || a.timeout > 30))
        throw new Error("javascript_timeout_invalid: timeout must be greater than 0 and at most 30 seconds");
      const adHocCode = String(a["code"] ?? "");
      // Composed modules have no ambient network authority. Keep that guarantee explicit at the
      // boundary even when a runner implementation accidentally exposes fetch or browser globals.
      if (/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(|\b(?:https?:\/\/|wss?:\/\/)/i.test(adHocCode)) {
        throw new Error("reserved_network_access: use an authorized Naelao CLI connector command");
      }
      await inspectMutation(adHocCode, {
        // JavaScript semicolons are not SQL statements. Actual RPC mutations still
        // enter their own host guards; retain catastrophic shell-pattern screening here.
        kind: "shell",
        ...(c.env.mutationGrant ? { token: c.env.mutationGrant } : {}),
        secret: c.env.platformSecret ?? "",
        resourceId: c.env.projectId ?? c.env.spaceId,
      });
      return runTier(
        c,
        "code-exec.run_js",
        adHocCode,
        2,
        (a["args"] as Record<string, unknown>) ?? {},
        undefined,
        a.capabilities as string[] | undefined,
        { wallMs: Number(a.timeout ?? 30) * 1000 }
      );
    },
  },
};

/** Environment selection is host-filtered; the normal native runner still checks live grants,
 * deployed images, workspace scope, concurrency, execution ceiling and billing admission. */
export async function runEnvironmentBash(command: string, installation: import("../container-policy.js").InstalledContainer, ctx: PrebuiltOpContext): Promise<unknown> {
  await authorizeEnvironmentCommand(command, ctx);
  return runTier(ctx, "container.extension_binary", BASH_HARNESS, 6, { commands: command, timeout: 30 }, installation);
}
export async function authorizeEnvironmentCommand(command: string, ctx: PrebuiltOpContext): Promise<void> {
  if (!ctx.env.nativeExecutionAllowed || (ctx.env.maxTier ?? 0) < 6) throw new Error("environment_native_execution_denied");
  await inspectMutation(command, { kind: "shell", ...(ctx.env.mutationGrant ? { token: ctx.env.mutationGrant } : {}), secret: ctx.env.platformSecret ?? "", resourceId: ctx.env.projectId ?? ctx.env.spaceId });
  for (const stage of parseAdmittedShell(command).flatMap(pipeline => pipeline.commands)) {
    if (!ctx.authorizeShell || !await ctx.authorizeShell({ kind: "command", name: stage.argv[0] ?? "" })) throw new Error("environment_shell_permission_denied");
  }
}

function parseAdmittedShell(command: string): ReturnType<typeof parseShell> {
  try { return parseShell(command); }
  catch (error) {
    if (error instanceof Error && error.message === "shell_substitution_not_supported") {
      throw Object.assign(new Error("Nested shell commands cannot be authorized from the outer command. Rewrite them as explicit commands or use an approved capability workflow."), {
        capability_error: { code: "shell_capability_dynamic_execution_unsupported", required_tier: 6 as const },
      });
    }
    throw error;
  }
}
