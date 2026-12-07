/**
 * `python3` / `python` / `pip` / `node` / `js-exec` for the just-bash agent shell.
 *
 * The model just types the command. A background "hypervisor" picks the tier: a fresh V8 isolate when the script
 * fits (pure stdlib Python, plain JS), otherwise the project container, escalating automatically when the isolate
 * fails for a reason a container can fix and remembering what worked (`TierMemory`).
 *
 * Wiring (done by the caller, not here):
 *  - `hooks.isolate` runs `buildPythonShellHarness()` for `language: "python"` (args `{code, stdin, argv, files, cwd}`)
 *    or `buildJsShellHarness(req.code)` for `language: "javascript"` (args `{stdin, argv, files, cwd}`) through
 *    `runIsolate`, and maps the returned `{exit_code, stdout, stderr, files}` (or an isolate error code) to a result.
 *    Isolate error codes must land in `stderr` so `shouldEscalate` can see them.
 *  - `hooks.container` runs a shell command in the Tier 6 container with `files` written first.
 *  - Isolate request size is bounded: gathered files plus code above ~900 KB go straight to the container.
 */
import type { Command, ExecResult, ResolvedCommandContext } from "just-bash/browser";
import { classifyPython, pythonImports, shouldEscalate, sharedTierMemory, TierMemory, type RuntimeTier } from "./python-router.js";

export type RuntimeLanguage = "python" | "javascript";
export interface RuntimeRunResult { exit_code: number; stdout: string; stderr: string; files?: Record<string, string | null> }
export interface RuntimeHooks {
  isolate(req: { language: RuntimeLanguage; code: string; stdin: string; argv: string[]; files: Record<string, string>; cwd: string; modules?: Record<string, string> }): Promise<RuntimeRunResult>;
  container?(req: { command: string; files: Record<string, string> }): Promise<RuntimeRunResult>;
  /** Billing / telemetry: one call per attempt. `escalated` is true for a container retry after a failed isolate run. */
  onStep?(step: { runtime: RuntimeLanguage; tier: RuntimeTier; ms: number; exit_code: number; escalated: boolean }): void;
}
type DefineCommand = (name: string, execute: (args: string[], ctx: ResolvedCommandContext) => Promise<ExecResult>) => Command;

const PYTHON_VERSION = "Python 3.12.x (naelao isolate)";
const NODE_VERSION = "v22.0.0 (naelao isolate)";
const PIP_MESSAGE = "needs the project container; pure stdlib python runs in the isolate";
const TMP_DIR = "/workspace/.naelao/tmp";
const MAX_FILE_BYTES = 1024 * 1024, MAX_GATHER_BYTES = 4 * 1024 * 1024, MAX_ISOLATE_PAYLOAD = 900_000, MAX_ISOLATE_STDIN = 1024 * 1024;
const PATH_LITERAL = /(["'`])((?:\.{0,2}\/)?(?:[\w@%+=:,.~-]+\/)*[\w@%+=:,.~-]+\.[A-Za-z0-9]{1,8}|\/(?:[\w@%+=:,.~-]+\/?)+)\1/g;

const quote = (value: string): string => "'" + value.replace(/'/g, `'\\''`) + "'";
const done = (stdout: string, stderr = "", exitCode = 0): ExecResult => ({ stdout, stderr, exitCode, stdoutKind: "text" });
const enc = (text: string): number => new TextEncoder().encode(text).byteLength;

/** ctx.stdin is a latin1-shaped byte string; interpret it as UTF-8 text. */
function stdinText(stdin: string): string {
  if (!stdin) return "";
  const bytes = new Uint8Array(stdin.length);
  for (let i = 0; i < stdin.length; i++) bytes[i] = stdin.charCodeAt(i) & 0xff;
  return new TextDecoder().decode(bytes);
}

/** Existing workspace text files the source (or argv) names: quoted path literals and plain file arguments. */
export async function gatherFiles(fs: ResolvedCommandContext["fs"], cwd: string, texts: string[], args: string[]): Promise<Record<string, string>> {
  const candidates = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(PATH_LITERAL)) { if (match[2]) candidates.add(match[2]); if (candidates.size >= 64) break; }
  for (const arg of args) if (arg && !arg.startsWith("-") && arg.length < 512) candidates.add(arg);
  const files: Record<string, string> = {};
  let total = 0;
  for (const candidate of candidates) {
    if (candidate.includes("://") || candidate.includes("\0")) continue;
    try {
      const path = fs.resolvePath(cwd, candidate);
      if (path in files) continue;
      const stat = await fs.stat(path);
      if (!stat.isFile || stat.size > MAX_FILE_BYTES || total + stat.size > MAX_GATHER_BYTES) continue;
      const content = await fs.readFile(path);
      if (content.includes("\0")) continue;
      files[path] = content; total += stat.size;
    } catch { /* missing or unreadable: the script will see it as absent */ }
  }
  return files;
}

const LISTS_DIRECTORY = /\b(?:listdir|scandir|iterdir|glob|walk)\b|readdirSync|readdir\(/;

/**
 * Workspace files a Python script needs beyond the paths it spells out: the local modules it
 * imports (recursively, so `import roman` from test_roman.py works) and, when it lists a folder,
 * the small files directly in its working directory. Before this, only quoted path literals were
 * sent to the isolate, so every sibling import failed with ModuleNotFoundError (staging).
 */
export async function gatherPythonSupport(fs: ResolvedCommandContext["fs"], roots: string[], sources: string[], files: Record<string, string>, listCwd?: string): Promise<void> {
  let total = Object.values(files).reduce((sum, text) => sum + enc(text), 0);
  const add = async (path: string): Promise<boolean> => {
    if (path in files) return true;
    try {
      const stat = await fs.stat(path);
      if (!stat.isFile || stat.size > MAX_FILE_BYTES || total + stat.size > MAX_GATHER_BYTES) return false;
      const content = await fs.readFile(path);
      if (content.includes("\0")) return false;
      files[path] = content; total += stat.size;
      return true;
    } catch { return false; }
  };
  const queue = [...sources];
  const seen = new Set<string>();
  let modules = 0;
  while (queue.length && modules < 40) {
    const source = queue.shift()!;
    for (const name of pythonImports(source)) {
      const parts = name.split(".");
      // `import a.b` loads a/__init__.py then a/b; check every prefix.
      for (let depth = 1; depth <= parts.length; depth++) {
        const rel = parts.slice(0, depth).join("/");
        if (seen.has(rel)) continue;
        seen.add(rel);
        for (const root of roots) {
          for (const candidate of [`${rel}.py`, `${rel}/__init__.py`]) {
            const path = fs.resolvePath(root, candidate);
            const had = path in files;
            if (await add(path)) { if (!had) { queue.push(files[path]!); modules++; } break; }
          }
        }
      }
    }
  }
  if (listCwd) {
    try {
      let count = 0;
      for (const name of (await fs.readdir(listCwd)).sort()) {
        if (count >= 40) break;
        if (await add(fs.resolvePath(listCwd, name))) count++;
      }
    } catch { /* an unreadable folder lists as empty */ }
  }
}

const JS_LOCAL_REQUIRE = /\brequire\s*\(\s*(["'])(\.{1,2}\/[^"']+)\1\s*\)/g;

/** Gather only statically named relative CommonJS dependencies from the virtual workspace. */
export async function gatherJavascriptSupport(
  fs: ResolvedCommandContext["fs"],
  entryPath: string,
  entrySource: string,
  files: Record<string, string>,
): Promise<{ sources: string[]; modules: Record<string, string> }> {
  let total = Object.values(files).reduce((sum, text) => sum + enc(text), 0);
  const pending: Array<{ path: string; source: string }> = [{ path: entryPath, source: entrySource }];
  const attempted = new Set<string>();
  const gatheredSources: string[] = [];
  const modules: Record<string, string> = {};
  while (pending.length && gatheredSources.length < 40) {
    const current = pending.shift()!;
    for (const match of current.source.matchAll(JS_LOCAL_REQUIRE)) {
      const request = match[2]!;
      const base = fs.resolvePath(current.path, "..");
      const resolved = fs.resolvePath(base, request);
      const candidates = /\.[A-Za-z0-9]+$/.test(resolved)
        ? [resolved]
        : [resolved, `${resolved}.js`, `${resolved}.cjs`, `${resolved}.json`, `${resolved}/index.js`, `${resolved}/index.cjs`, `${resolved}/index.json`];
      for (const candidate of candidates) {
        if (attempted.has(candidate)) {
          break;
        }
        attempted.add(candidate);
        try {
          const stat = await fs.stat(candidate);
          if (!stat.isFile || stat.size > MAX_FILE_BYTES || total + stat.size > MAX_GATHER_BYTES) break;
          const source = await fs.readFile(candidate);
          if (source.includes("\0")) break;
          files[candidate] = source;
          modules[candidate] = source;
          total += enc(source);
          gatheredSources.push(source);
          pending.push({ path: candidate, source });
          break;
        } catch { /* unresolved local dependencies are reported by the isolate and can escalate */ }
      }
    }
  }
  return { sources: gatheredSources, modules };
}

async function writeBack(fs: ResolvedCommandContext["fs"], cwd: string, files: Record<string, string | null> | undefined): Promise<string> {
  let warnings = "";
  for (const [name, content] of Object.entries(files ?? {})) {
    try {
      const path = fs.resolvePath(cwd, name);
      if (content === null) { await fs.rm(path, { force: true }); continue; }
      const slash = path.lastIndexOf("/");
      if (slash > 0) await fs.mkdir(path.slice(0, slash), { recursive: true });
      await fs.writeFile(path, content);
    } catch (error) { warnings += `naelao: could not apply file change ${name}: ${error instanceof Error ? error.message : String(error)}\n`; }
  }
  return warnings;
}

/** What to run, independent of tier. */
interface RunSpec {
  runtime: RuntimeLanguage;
  source: string;
  /** sys.argv / process.argv tail handed to the isolate. */
  sysArgv: string[];
  /** Raw command-line arguments (classification looks at `-m`). */
  cliArgs: string[];
  /** Container invocation: interpreter, leading flags, and what to run. */
  bin: string; flags: string[]; rest: string[];
  target: { kind: "file"; path: string } | { kind: "module"; name: string } | { kind: "temp"; ext: string } | { kind: "inline"; flag: string; code: string };
}
type Parsed = { kind: "exit"; result: ExecResult } | { kind: "run"; spec: RunSpec } | { kind: "stdin-or-nothing"; spec: Omit<RunSpec, "source"> };

const PY_IGNORED_FLAGS = new Set(["-u", "-B", "-E", "-s", "-S", "-I", "-O", "-OO", "-q", "-b", "-bb", "-d", "-v", "-x", "-R", "-P"]);

async function parsePython(bin: string, args: string[], ctx: ResolvedCommandContext): Promise<Parsed> {
  const flags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--version" || arg === "-V") return { kind: "exit", result: done(PYTHON_VERSION + "\n") };
    if (arg === "-W" || arg === "-X") { flags.push(arg, args[i + 1] ?? ""); i++; continue; }
    if (PY_IGNORED_FLAGS.has(arg)) { flags.push(arg); continue; }
    const base = { runtime: "python" as const, bin, flags, cliArgs: args };
    if (arg === "-c") {
      const code = args[i + 1];
      if (code === undefined) return { kind: "exit", result: done("", `${bin}: Argument expected for the -c option\n`, 2) };
      const rest = args.slice(i + 2);
      return { kind: "run", spec: { ...base, source: code, sysArgv: ["-c", ...rest], rest, target: { kind: "temp", ext: "py" } } };
    }
    if (arg === "-m") {
      const name = args[i + 1] ?? "";
      if (!/^[A-Za-z_][\w.]*$/.test(name)) return { kind: "exit", result: done("", `${bin}: No module name given for -m\n`, 2) };
      const rest = args.slice(i + 2);
      return { kind: "run", spec: { ...base, source: `import runpy\nrunpy.run_module(${JSON.stringify(name)}, run_name="__main__", alter_sys=True)\n`,
        sysArgv: [name, ...rest], rest, target: { kind: "module", name } } };
    }
    if (arg === "-") { const rest = args.slice(i + 1); return { kind: "stdin-or-nothing", spec: { ...base, sysArgv: ["-", ...rest], rest, target: { kind: "temp", ext: "py" } } }; }
    if (arg.startsWith("-")) return { kind: "exit", result: done("", `${bin}: unsupported option ${arg} (naelao isolate)\n`, 2) };
    const rest = args.slice(i + 1);
    const path = ctx.fs.resolvePath(ctx.cwd, arg);
    try {
      return { kind: "run", spec: { ...base, source: await ctx.fs.readFile(path), sysArgv: [arg, ...rest], rest, target: { kind: "file", path } } };
    } catch { return { kind: "exit", result: done("", `${bin}: can't open file '${arg}': [Errno 2] No such file or directory\n`, 2) }; }
  }
  return { kind: "stdin-or-nothing", spec: { runtime: "python", bin, flags, cliArgs: args, sysArgv: ["-"], rest: [], target: { kind: "temp", ext: "py" } } };
}

const JS_RESOURCE_FLAG = /^--(?:require|import|loader|experimental-loader|input-type|eval|print)$/;

async function parseNode(bin: string, args: string[], ctx: ResolvedCommandContext): Promise<Parsed> {
  const flags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--version" || arg === "-v") return { kind: "exit", result: done(NODE_VERSION + "\n") };
    const base = { runtime: "javascript" as const, bin, flags, cliArgs: args };
    if (arg === "-e" || arg === "--eval" || arg === "-p" || arg === "--print" || arg === "-pe") {
      const code = args[i + 1];
      if (code === undefined) return { kind: "exit", result: done("", `${bin}: ${arg} requires an argument\n`, 9) };
      const print = arg === "-p" || arg === "--print" || arg === "-pe";
      const rest = args.slice(i + 2);
      return { kind: "run", spec: { ...base, source: print ? `console.log(\n${code}\n)` : code, sysArgv: rest, rest,
        target: print ? { kind: "inline", flag: "-p", code } : { kind: "temp", ext: "js" } } };
    }
    if (arg === "-") { const rest = args.slice(i + 1); return { kind: "stdin-or-nothing", spec: { ...base, sysArgv: rest, rest, target: { kind: "temp", ext: "js" } } }; }
    if (JS_RESOURCE_FLAG.test(arg) || arg === "-r") return { kind: "exit", result: done("", `${bin}: ${arg} is not supported in the isolate shell\n`, 9) };
    if (arg.startsWith("-")) { flags.push(arg); continue; }
    const rest = args.slice(i + 1);
    const path = ctx.fs.resolvePath(ctx.cwd, arg);
    try {
      return { kind: "run", spec: { ...base, source: await ctx.fs.readFile(path), sysArgv: [path, ...rest], rest, target: { kind: "file", path } } };
    } catch { return { kind: "exit", result: done("", `Error: Cannot find module '${path}'\n`, 1) }; }
  }
  return { kind: "stdin-or-nothing", spec: { runtime: "javascript", bin, flags, cliArgs: args, sysArgv: [], rest: [], target: { kind: "temp", ext: "js" } } };
}

const JS_CONTAINER_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/^[ \t]*(?:import[ \t]*[\w{*"'(]|export[ \t])|\bimport\s*\(/m, "ES module syntax"],
  [/\brequire\s*\(\s*(["'`])(?!(?:node:)?(?:fs|fs\/promises|path|util|os)\1|\.{1,2}\/)/, "npm or native module"],
  [/\b(?:eval|Function)\s*\(|\bnew\s+Function\b/, "dynamic code"],
  [/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/, "network access"],
];
/** JS tier choice. The isolate offers a shimmed `fs`/`path`/`util`/`os` only. */
export function classifyJavascript(source: string): { tier: RuntimeTier; reason: string } {
  if (enc(source) > 256 * 1024) return { tier: "container", reason: "script larger than 256 KB" };
  for (const [pattern, reason] of JS_CONTAINER_PATTERNS) if (pattern.test(source)) return { tier: "container", reason };
  return { tier: "isolate", reason: "plain script" };
}

function containerCommand(spec: RunSpec, tmpBase: string): { command: string; files: Record<string, string>; temp: string[] } {
  const files: Record<string, string> = {};
  const tmp: string[] = [];
  let target: string[];
  switch (spec.target.kind) {
    case "file": target = [quote(spec.target.path)]; files[spec.target.path] = spec.source; break;
    case "module": target = ["-m", quote(spec.target.name)]; break;
    case "inline": target = [spec.target.flag, quote(spec.target.code)]; break;
    case "temp": { const path = `${tmpBase}.${spec.target.ext}`; files[path] = spec.source; tmp.push(path); target = [quote(path)]; break; }
  }
  const command = [spec.bin, ...spec.flags.map(quote), ...target, ...spec.rest.map(quote)].join(" ");
  return { command, files, temp: tmp };
}

async function runSpec(spec: RunSpec, stdin: string, ctx: ResolvedCommandContext, hooks: RuntimeHooks, memory: TierMemory): Promise<ExecResult> {
  const { runtime } = spec;
  const gathered = await gatherFiles(ctx.fs, ctx.cwd, [spec.source], spec.rest);
  // Local modules: their names count as the person's own code, and their sources are judged too
  // (a local helper that imports pandas still needs the container).
  const localModules = new Set<string>();
  let javascriptModules: Record<string, string> = {};
  let routedSource = spec.source;
  if (runtime === "python") {
    const scriptDir = spec.target.kind === "file" ? ctx.fs.resolvePath(spec.target.path, "..") : ctx.cwd;
    const roots = scriptDir === ctx.cwd ? [ctx.cwd] : [scriptDir, ctx.cwd];
    await gatherPythonSupport(ctx.fs, roots, [spec.source, ...(spec.target.kind === "module" ? [`import ${spec.target.name}`] : [])], gathered,
      LISTS_DIRECTORY.test(spec.source) ? ctx.cwd : undefined);
    for (const [path, text] of Object.entries(gathered)) {
      if (!path.endsWith(".py")) continue;
      const root = roots.find((r) => path.startsWith(r.replace(/\/+$/, "") + "/"));
      const top = root ? path.slice(root.replace(/\/+$/, "").length + 1).split("/")[0]!.replace(/\.py$/, "") : undefined;
      if (top && /^[A-Za-z_]\w*$/.test(top)) { localModules.add(top); routedSource += "\n" + text; }
    }
  } else {
    const entryPath = spec.target.kind === "file" ? spec.target.path : ctx.fs.resolvePath(ctx.cwd, "__naelao_inline__.js");
    const support = await gatherJavascriptSupport(ctx.fs, entryPath, spec.source, gathered);
    javascriptModules = support.modules;
    routedSource += "\n" + support.sources.join("\n");
  }
  if (spec.target.kind === "file") delete gathered[spec.target.path];
  const payload = enc(spec.source) + Object.values(gathered).reduce((sum, text) => sum + enc(text), 0);
  const key = await TierMemory.keyOf(spec.source, runtime + "\0");

  let tier: RuntimeTier;
  if (!hooks.container) tier = "isolate";
  else if (memory.get(key) === "container") tier = "container";
  else if (payload > MAX_ISOLATE_PAYLOAD || enc(stdin) > MAX_ISOLATE_STDIN) tier = "container";
  else tier = (runtime === "python" ? classifyPython(routedSource, spec.cliArgs, localModules) : classifyJavascript(routedSource)).tier;

  const attempt = async (which: RuntimeTier, escalated: boolean): Promise<RuntimeRunResult> => {
    const started = Date.now();
    let result: RuntimeRunResult;
    try {
      if (which === "isolate") result = await hooks.isolate({ language: runtime, code: spec.source, stdin, argv: spec.sysArgv, files: gathered, cwd: ctx.cwd,
        ...(runtime === "javascript" ? { modules: javascriptModules } : {}) });
      else {
        const tmpBase = `${TMP_DIR}/${key.slice(0, 16)}`;
        const built = containerCommand(spec, tmpBase);
        const files = { ...gathered, ...built.files };
        let command = built.command;
        const cleanup = [...built.temp];
        if (stdin) { const path = `${tmpBase}.stdin`; files[path] = stdin; command += ` < ${quote(path)}`; cleanup.push(path); }
        command = `cd ${quote(ctx.cwd)} && ${command}`;
        if (cleanup.length) command += `; rc=$?; rm -f ${cleanup.map(quote).join(" ")}; exit $rc`;
        result = await hooks.container!({ command, files });
      }
    } catch (error) { result = { exit_code: 1, stdout: "", stderr: `${which}_error: ${error instanceof Error ? error.message : String(error)}\n` }; }
    try { hooks.onStep?.({ runtime, tier: which, ms: Date.now() - started, exit_code: result.exit_code, escalated }); } catch { /* telemetry must not fail the run */ }
    return result;
  };

  let result = await attempt(tier, false);
  if (tier === "isolate" && hooks.container && shouldEscalate(result.stderr, result.exit_code)) {
    memory.set(key, "container");
    result = await attempt("container", true);
  } else if (tier === "isolate" && !hooks.container && shouldEscalate(result.stderr, result.exit_code)) {
    // Explain the supported recovery path without claiming that a package install or a
    // container allocation happened. Keep the interpreter's original diagnostic intact.
    result.stderr += "This Python command needs the project container; enable Tier 6 for this Project, then retry the same command.\n";
  } else if (result.exit_code === 0) memory.set(key, tier);
  const warnings = await writeBack(ctx.fs, ctx.cwd, result.files);
  return done(result.stdout, result.stderr + warnings, result.exit_code);
}

async function runPackageManager(name: string, args: string[], ctx: ResolvedCommandContext, hooks: RuntimeHooks): Promise<ExecResult> {
  const sub = args.find((arg) => !arg.startsWith("-"));
  if (!sub || args.includes("--version") || args.includes("-V")) return done(`pip (naelao): packages install in the project container\n`);
  if (!hooks.container) return done("", `pip ${sub} ${PIP_MESSAGE}\n`, 1);
  const files = await gatherFiles(ctx.fs, ctx.cwd, [], args);
  const started = Date.now();
  let result: RuntimeRunResult;
  try { result = await hooks.container({ command: `cd ${quote(ctx.cwd)} && ${[name, ...args].map(quote).join(" ")}`, files }); }
  catch (error) { result = { exit_code: 1, stdout: "", stderr: `container_error: ${error instanceof Error ? error.message : String(error)}\n` }; }
  try { hooks.onStep?.({ runtime: "python", tier: "container", ms: Date.now() - started, exit_code: result.exit_code, escalated: false }); } catch { /* ignore */ }
  const warnings = await writeBack(ctx.fs, ctx.cwd, result.files);
  return done(result.stdout, result.stderr + warnings, result.exit_code);
}

/** Commands for `python3`, `python`, `pip`, `pip3`, `node`, `js-exec`. Pass `memory` to isolate tier learning (tests). */
export function createRuntimeCommands(defineCommand: DefineCommand, hooks: RuntimeHooks, memory: TierMemory = sharedTierMemory): Command[] {
  const interpreter = (name: string, parse: typeof parsePython) => defineCommand(name, async (args, ctx) => {
    const parsed = await parse(name, args, ctx);
    if (parsed.kind === "exit") return parsed.result;
    const stdin = stdinText(ctx.stdin as unknown as string);
    if (parsed.kind === "stdin-or-nothing") {
      if (!stdin.trim()) return done("", `${name}: interactive mode is not available; pass a script, -c CODE or a heredoc\n`, 2);
      return runSpec({ ...parsed.spec, source: stdin }, "", ctx, hooks, memory);
    }
    return runSpec(parsed.spec, stdin, ctx, hooks, memory);
  });
  return [
    interpreter("python3", parsePython), interpreter("python", parsePython),
    interpreter("node", parseNode), interpreter("js-exec", parseNode),
    defineCommand("pip", (args, ctx) => runPackageManager("pip", args, ctx, hooks)),
    defineCommand("pip3", (args, ctx) => runPackageManager("pip3", args, ctx, hooks)),
  ];
}

/**
 * In-isolate Python program (a Python Worker module, `{py: ...}`), same call convention as `buildPythonHarness`:
 * POST `{args: {code, stdin, argv, files, cwd}}` -> `{ok, result: {exit_code, stdout, stderr, files}}`.
 * `files` maps absolute paths to text; changed or created files come back as text, deleted ones as null.
 * The virtual filesystem patches builtins.open/io.open, os.path.exists/isfile/isdir/getsize, os.listdir/makedirs/mkdir/
 * remove/unlink/getcwd and pathlib.Path.exists/is_file/is_dir/mkdir/unlink/iterdir (read_text/write_text go through open).
 * Binary file contents are round-tripped as UTF-8 text (lossy for non-UTF-8 data).
 */
export function buildPythonShellHarness(outputBytes = 1_048_576): string {
  return String.raw`from workers import WorkerEntrypoint, Response
import builtins, contextlib, errno, importlib.abc, importlib.util, io, json, os, pathlib, posixpath, sys, traceback

class _Out(io.StringIO):
    def __init__(self, limit):
        super().__init__()
        self._limit = limit
        self._size = 0
        self._cut = False
    def write(self, s):
        if self._cut:
            return len(s)
        n = len(s.encode('utf-8', 'replace'))
        if self._size + n > self._limit:
            self._cut = True
            super().write('\n[naelao: output truncated]\n')
            return len(s)
        self._size += n
        return super().write(s)
    def reconfigure(self, **kwargs):
        pass
    @property
    def buffer(self):
        out = self
        class _B:
            def write(self, b):
                out.write(bytes(b).decode('utf-8', 'replace'))
                return len(b)
            def flush(self):
                pass
        return _B()

class _TW(io.StringIO):
    def __init__(self, initial, seek_start, commit):
        super().__init__()
        self._commit = commit
        self.write(initial)
        if seek_start:
            self.seek(0)
    def flush(self):
        if not self.closed:
            self._commit(self.getvalue())
        super().flush()
    def close(self):
        if not self.closed:
            self._commit(self.getvalue())
        super().close()

class _BW(io.BytesIO):
    def __init__(self, initial, seek_start, commit):
        super().__init__()
        self._commit = commit
        self.write(initial.encode('utf-8'))
        if seek_start:
            self.seek(0)
    def flush(self):
        if not self.closed:
            self._commit(self.getvalue().decode('utf-8', 'replace'))
        super().flush()
    def close(self):
        if not self.closed:
            self._commit(self.getvalue().decode('utf-8', 'replace'))
        super().close()

def _naelao_run(params):
    code = str(params.get('code') or '')
    argv = [str(a) for a in (params.get('argv') or [])]
    cwd = str(params.get('cwd') or '/')
    files = {str(k): str(v) for k, v in dict(params.get('files') or {}).items()}
    initial = dict(files)
    deleted = set()
    dirs = set()
    writers = []
    real_open = builtins.open
    real_exists, real_isfile, real_isdir = os.path.exists, os.path.isfile, os.path.isdir
    real_listdir, real_remove = os.listdir, os.remove
    prefix_cwd = cwd.rstrip('/') + '/'

    def norm(p):
        if isinstance(p, bytes):
            p = p.decode('utf-8', 'replace')
        return posixpath.normpath(posixpath.join(cwd, os.fspath(p)))
    def mine(p):
        return p == cwd or p.startswith(prefix_cwd) or p.startswith('/workspace')
    def is_dir(p):
        if p == '/' or p in dirs:
            return True
        pre = p.rstrip('/') + '/'
        return any(f.startswith(pre) for f in files) or any(d.startswith(pre) for d in dirs)
    def add_dirs(p):
        while p and p != '/' and p not in dirs:
            dirs.add(p)
            p = posixpath.dirname(p)
    def names_in(p):
        pre = p.rstrip('/') + '/'
        out = set()
        for f in list(files) + list(dirs):
            if f.startswith(pre) and f != p:
                out.add(f[len(pre):].split('/')[0])
        return sorted(out)

    def v_open(file, mode='r', buffering=-1, encoding=None, errors=None, newline=None, closefd=True, opener=None):
        if isinstance(file, int):
            return real_open(file, mode, buffering, encoding, errors, newline, closefd, opener)
        path = norm(file)
        binary = 'b' in mode
        if not any(c in mode for c in 'wax+'):
            if path in files:
                if binary:
                    return io.BytesIO(files[path].encode('utf-8'))
                return io.StringIO(files[path], newline=newline)
            if is_dir(path):
                raise IsADirectoryError(errno.EISDIR, 'Is a directory', file)
            if mine(path):
                raise FileNotFoundError(errno.ENOENT, 'No such file or directory', file)
            return real_open(file, mode, buffering, encoding, errors, newline, closefd, opener)
        if 'x' in mode and path in files:
            raise FileExistsError(errno.EEXIST, 'File exists', file)
        if 'r' in mode and path not in files:
            raise FileNotFoundError(errno.ENOENT, 'No such file or directory', file)
        if path not in files and is_dir(path):
            raise IsADirectoryError(errno.EISDIR, 'Is a directory', file)
        def commit(value):
            files[path] = value
            deleted.discard(path)
            add_dirs(posixpath.dirname(path))
        keep = 'a' in mode or 'r' in mode
        writer = (_BW if binary else _TW)(files.get(path, '') if keep else '', 'r' in mode, commit)
        commit(files.get(path, '') if keep else '')
        writers.append(writer)
        return writer

    def v_exists(p):
        if isinstance(p, int):
            return real_exists(p)
        q = norm(p)
        return q in files or is_dir(q) or (not mine(q) and real_exists(p))
    def v_isfile(p):
        if isinstance(p, int):
            return real_isfile(p)
        q = norm(p)
        return q in files or (not mine(q) and real_isfile(p))
    def v_isdir(p):
        if isinstance(p, int):
            return real_isdir(p)
        q = norm(p)
        return is_dir(q) or (not mine(q) and real_isdir(p))
    def v_getsize(p):
        q = norm(p)
        if q in files:
            return len(files[q].encode('utf-8'))
        raise FileNotFoundError(errno.ENOENT, 'No such file or directory', p)
    def v_listdir(p='.'):
        q = norm(p)
        if is_dir(q):
            return names_in(q)
        if mine(q):
            raise FileNotFoundError(errno.ENOENT, 'No such file or directory', p)
        return real_listdir(p)
    def v_makedirs(name, mode=0o777, exist_ok=False):
        q = norm(name)
        if q in files or (is_dir(q) and not exist_ok):
            raise FileExistsError(errno.EEXIST, 'File exists', name)
        add_dirs(q)
    def v_mkdir(path, mode=0o777, *a, **k):
        q = norm(path)
        if q in files or is_dir(q):
            raise FileExistsError(errno.EEXIST, 'File exists', path)
        add_dirs(q)
    def v_remove(p, *a, **k):
        q = norm(p)
        if q in files:
            del files[q]
            deleted.add(q)
        elif mine(q):
            raise FileNotFoundError(errno.ENOENT, 'No such file or directory', p)
        else:
            real_remove(p)
    def v_getcwd():
        return cwd
    def p_exists(self, *a, **k):
        return v_exists(str(self))
    def p_is_file(self, *a, **k):
        return v_isfile(str(self))
    def p_is_dir(self, *a, **k):
        return v_isdir(str(self))
    def p_mkdir(self, mode=0o777, parents=False, exist_ok=False):
        v_makedirs(str(self), exist_ok=exist_ok)
    def p_unlink(self, missing_ok=False):
        try:
            v_remove(str(self))
        except FileNotFoundError:
            if not missing_ok:
                raise
    def p_iterdir(self):
        for n in v_listdir(str(self)):
            yield self / n

    patches = [
        (builtins, 'open', v_open), (io, 'open', v_open),
        (os.path, 'exists', v_exists), (os.path, 'isfile', v_isfile), (os.path, 'isdir', v_isdir), (os.path, 'getsize', v_getsize),
        (os, 'listdir', v_listdir), (os, 'makedirs', v_makedirs), (os, 'mkdir', v_mkdir), (os, 'remove', v_remove),
        (os, 'unlink', v_remove), (os, 'getcwd', v_getcwd),
        (pathlib.Path, 'exists', p_exists), (pathlib.Path, 'is_file', p_is_file), (pathlib.Path, 'is_dir', p_is_dir),
        (pathlib.Path, 'mkdir', p_mkdir), (pathlib.Path, 'unlink', p_unlink), (pathlib.Path, 'iterdir', p_iterdir),
    ]
    # Local modules (roman.py beside test_roman.py) live in the virtual files, which the normal
    # import system cannot see. Modules loaded this way are dropped afterwards so a reused isolate
    # never serves a stale copy to the next run.
    script = argv[0] if argv and argv[0] not in ('-c', '-', '') and not argv[0].startswith('-') else None
    roots = []
    for root in ([posixpath.dirname(norm(script))] if script else []) + [cwd]:
        if root not in roots:
            roots.append(root)
    loaded = []
    class _VFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
        def find_spec(self, fullname, path=None, target=None):
            rel = fullname.replace('.', '/')
            for root in roots:
                for cand, pkg in ((posixpath.join(root, rel + '.py'), False), (posixpath.join(root, rel, '__init__.py'), True)):
                    if cand in files:
                        spec = importlib.util.spec_from_loader(fullname, self, origin=cand, is_package=pkg)
                        spec.has_location = True
                        return spec
            return None
        def create_module(self, spec):
            return None
        def exec_module(self, module):
            origin = module.__spec__.origin
            module.__file__ = origin
            if module.__spec__.submodule_search_locations is not None:
                module.__path__ = [posixpath.dirname(origin)]
            loaded.append(module.__name__)
            exec(compile(files[origin], origin, 'exec'), module.__dict__)
    finder = _VFinder()
    saved = [(o, n, getattr(o, n)) for o, n, _ in patches]
    saved_sys = (sys.argv, sys.stdin)
    stdout, stderr = _Out(${outputBytes}), _Out(${outputBytes})
    status = 0
    try:
        for o, n, f in patches:
            setattr(o, n, f)
        sys.meta_path.insert(0, finder)
        sys.argv = argv or ['-c']
        sys.stdin = io.StringIO(str(params.get('stdin') or ''))
        name = argv[0] if argv and argv[0] not in ('-c', '-', '') else '<string>'
        namespace = {'__name__': '__main__'}
        if name != '<string>':
            namespace['__file__'] = name
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            try:
                exec(compile(code, name, 'exec'), namespace)
            except SystemExit as exit_:
                c = exit_.code
                if c is None:
                    status = 0
                elif isinstance(c, int):
                    status = c
                else:
                    sys.stderr.write(str(c) + '\n')
                    status = 1
            except BaseException as error:
                tb = error.__traceback__.tb_next if error.__traceback__ else None
                if tb is not None:
                    sys.stderr.write('Traceback (most recent call last):\n')
                    sys.stderr.write(''.join(traceback.format_tb(tb)))
                sys.stderr.write(''.join(traceback.format_exception_only(type(error), error)))
                status = 1
        for w in writers:
            if not w.closed:
                w.close()
    finally:
        for o, n, f in saved:
            setattr(o, n, f)
        if finder in sys.meta_path:
            sys.meta_path.remove(finder)
        for m in loaded:
            sys.modules.pop(m, None)
        sys.argv, sys.stdin = saved_sys
    changed = {p: v for p, v in files.items() if initial.get(p) != v}
    for p in deleted:
        if p not in files:
            changed[p] = None
    return {'exit_code': status, 'stdout': stdout.getvalue(), 'stderr': stderr.getvalue(), 'files': changed}

class Default(WorkerEntrypoint):
    async def fetch(self, request):
        payload = await request.json()
        args = payload.to_py() if hasattr(payload, 'to_py') else dict(payload)
        try:
            body = {'ok': True, 'result': _naelao_run(args.get('args', {}))}
        except Exception as error:
            body = {'ok': False, 'error': str(error)[:2000]}
        return Response(json.dumps(body), headers={'content-type': 'application/json'})
`;
}

const JS_PROLOGUE = String.raw`export async function run(args) {
  const __files = Object.assign({}, args.files || {});
  const __orig = Object.assign({}, __files);
  const __deleted = [];
  const __dirs = [];
  const __cwd = String(args.cwd || "/");
  const __stdin = String(args.stdin || "");
  const __out = [], __err = [];
  let __size = 0, __cut = false;
  const __push = (buf, s) => {
    s = String(s); __size += s.length;
    if (__size <= __LIMIT) buf.push(s);
    else if (!__cut) { __cut = true; buf.push("\n[naelao: output truncated]\n"); }
  };
  const __show = (v) => {
    if (typeof v === "string") return v;
    if (v === undefined) return "undefined";
    if (typeof v === "function") return "[Function: " + (v.name || "anonymous") + "]";
    if (v instanceof Error) return String(v.stack || v);
    if (typeof v === "bigint") return String(v) + "n";
    try { const s = JSON.stringify(v, (k, x) => typeof x === "bigint" ? String(x) + "n" : x, 2); return s === undefined ? String(v) : s; }
    catch (e) { return String(v); }
  };
  const __format = (list) => {
    list = Array.prototype.slice.call(list);
    if (typeof list[0] === "string" && list[0].indexOf("%") >= 0) {
      let i = 1;
      list[0] = list[0].replace(/%[sdifjoO%]/g, (m) => {
        if (m === "%%") return "%";
        if (i >= list.length) return m;
        const v = list[i++];
        if (m === "%d" || m === "%i") return String(m === "%i" ? parseInt(v) : Number(v));
        if (m === "%f") return String(parseFloat(v));
        return m === "%s" && typeof v === "string" ? v : __show(v);
      });
      list = [list[0]].concat(list.slice(i));
    }
    return list.map(__show).join(" ");
  };
  const __console = {
    log: (...a) => __push(__out, __format(a) + "\n"), info: (...a) => __push(__out, __format(a) + "\n"),
    debug: (...a) => __push(__out, __format(a) + "\n"), dir: (...a) => __push(__out, __format(a) + "\n"),
    table: (...a) => __push(__out, __format(a) + "\n"),
    error: (...a) => __push(__err, __format(a) + "\n"), warn: (...a) => __push(__err, __format(a) + "\n"),
    trace: (...a) => __push(__err, __format(a) + "\n"),
    assert: (c, ...a) => { if (!c) __push(__err, "Assertion failed" + (a.length ? ": " + __format(a) : "") + "\n"); },
    time: () => {}, timeEnd: () => {}, group: () => {}, groupEnd: () => {},
  };
  const __normalize = (p) => {
    const abs = p.charAt(0) === "/", out = [];
    for (const part of p.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") { if (out.length) out.pop(); continue; }
      out.push(part);
    }
    return (abs ? "/" : "") + out.join("/") || (abs ? "/" : ".");
  };
  const __resolve = (...parts) => {
    let p = "";
    for (let i = parts.length - 1; i >= 0 && p.charAt(0) !== "/"; i--) if (parts[i]) p = parts[i] + (p ? "/" + p : "");
    if (p.charAt(0) !== "/") p = __cwd + "/" + p;
    return __normalize(p);
  };
  const __path = {
    sep: "/", delimiter: ":", normalize: __normalize, resolve: __resolve,
    join: (...parts) => __normalize(parts.filter(Boolean).join("/") || "."),
    isAbsolute: (p) => String(p).charAt(0) === "/",
    dirname: (p) => { const n = __normalize(String(p)), i = n.lastIndexOf("/"); return i < 0 ? "." : i === 0 ? "/" : n.slice(0, i); },
    basename: (p, ext) => { let b = String(p).replace(/\/+$/, ""); b = b.slice(b.lastIndexOf("/") + 1); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; },
    extname: (p) => { const b = String(p).slice(String(p).lastIndexOf("/") + 1), i = b.lastIndexOf("."); return i > 0 ? b.slice(i) : ""; },
  };
  const __enoent = (op, p) => { const e = new Error("ENOENT: no such file or directory, " + op + " '" + p + "'"); e.code = "ENOENT"; e.errno = -2; return e; };
  const __isDir = (k) => { const pre = k.replace(/\/+$/, "") + "/"; return k === "/" || __dirs.indexOf(k) >= 0 || Object.keys(__files).some((f) => f.startsWith(pre)); };
  const __text = (d) => typeof d === "string" ? d : (d instanceof Uint8Array ? new TextDecoder().decode(d) : String(d));
  const __fs = {
    readFileSync(p) { if (p === 0 || p === "/dev/stdin") return __stdin; const k = __resolve(String(p)); if (!(k in __files)) throw __enoent("open", p); return __files[k]; },
    writeFileSync(p, d) { const k = __resolve(String(p)); __files[k] = __text(d); const i = __deleted.indexOf(k); if (i >= 0) __deleted.splice(i, 1); },
    appendFileSync(p, d) { const k = __resolve(String(p)); __fs.writeFileSync(k, (k in __files ? __files[k] : "") + __text(d)); },
    existsSync(p) { const k = __resolve(String(p)); return k in __files || __isDir(k); },
    unlinkSync(p) { const k = __resolve(String(p)); if (!(k in __files)) throw __enoent("unlink", p); delete __files[k]; __deleted.push(k); },
    rmSync(p, o) { const k = __resolve(String(p)); if (k in __files) { delete __files[k]; __deleted.push(k); } else if (!(o && o.force)) throw __enoent("rm", p); },
    mkdirSync(p) { __dirs.push(__resolve(String(p))); },
    readdirSync(p) {
      const k = __resolve(String(p)), pre = k.replace(/\/+$/, "") + "/";
      if (!__isDir(k)) throw __enoent("scandir", p);
      const names = {};
      for (const f of Object.keys(__files).concat(__dirs)) if (f.startsWith(pre) && f !== k) names[f.slice(pre.length).split("/")[0]] = 1;
      return Object.keys(names).sort();
    },
    statSync(p) {
      const k = __resolve(String(p)), file = k in __files;
      if (!file && !__isDir(k)) throw __enoent("stat", p);
      return { isFile: () => file, isDirectory: () => !file, size: file ? new TextEncoder().encode(__files[k]).length : 0 };
    },
  };
  __fs.promises = {
    readFile: async (p, o) => __fs.readFileSync(p, o), writeFile: async (p, d) => __fs.writeFileSync(p, d),
    appendFile: async (p, d) => __fs.appendFileSync(p, d), readdir: async (p) => __fs.readdirSync(p),
    unlink: async (p) => __fs.unlinkSync(p), rm: async (p, o) => __fs.rmSync(p, o), mkdir: async (p) => __fs.mkdirSync(p),
    stat: async (p) => __fs.statSync(p), access: async (p) => { if (!__fs.existsSync(p)) throw __enoent("access", p); },
  };
  const __util = {
    format: (...a) => __format(a), inspect: __show,
    promisify: (f) => (...a) => new Promise((res, rej) => f(...a, (e, v) => e ? rej(e) : res(v))),
  };
  const __os = { EOL: "\n", platform: () => "linux", homedir: () => "/", tmpdir: () => "/tmp", cpus: () => [], type: () => "Linux" };
  const __moduleFactories = Object.create(null);
  __MODULE_FACTORIES
  const __moduleCache = Object.create(null);
  const __resolveLocal = (name, parent) => {
    if (!String(name).startsWith("./") && !String(name).startsWith("../")) return null;
    const base = __normalize(__path.dirname(parent) + "/" + String(name));
    const candidates = /\.[A-Za-z0-9]+$/.test(base) ? [base] : [base, base + ".js", base + ".cjs", base + ".json", base + "/index.js", base + "/index.cjs", base + "/index.json"];
    for (const candidate of candidates) if (Object.prototype.hasOwnProperty.call(__moduleFactories, candidate)) return candidate;
    const e = new Error("Cannot find module '" + name + "' from '" + parent + "'"); e.code = "MODULE_NOT_FOUND"; throw e;
  };
  const __loadLocal = (id) => {
    if (Object.prototype.hasOwnProperty.call(__moduleCache, id)) return __moduleCache[id].exports;
    const module = { exports: {} };
    __moduleCache[id] = module;
    if (id.endsWith(".json")) {
      try { module.exports = JSON.parse(__moduleFactories[id]); }
      catch (e) { delete __moduleCache[id]; throw new SyntaxError("Invalid JSON module '" + id + "': " + String(e)); }
      return module.exports;
    }
    const localRequire = (name) => __req(name, id);
    __moduleFactories[id](module, module.exports, localRequire, id, __path.dirname(id));
    return module.exports;
  };
  const __req = (name, parent) => {
    const n = String(name).replace(/^node:/, "");
    if (n === "fs") return __fs;
    if (n === "fs/promises") return __fs.promises;
    if (n === "path" || n === "path/posix") return __path;
    if (n === "util") return __util;
    if (n === "os") return __os;
    const id = __resolveLocal(String(name), parent || __mainFile);
    if (id) return __loadLocal(id);
    const e = new Error("Cannot find module '" + name + "'"); e.code = "MODULE_NOT_FOUND"; throw e;
  };
  const __argv0 = String((args.argv || [])[0] || "");
  const __mainFile = /^\//.test(__argv0) && /\.(?:c|m)?js$/i.test(__argv0) ? __normalize(__argv0) : __resolve(__cwd + "/__naelao_inline__.js");
  const __entryRequire = (name) => __req(name, __mainFile);
  class __Exit { constructor(c) { this.code = c; } }
  const __handlers = {};
  const __process = {
    argv: ["node"].concat(args.argv || []), env: {}, platform: "linux", version: "v22.0.0", versions: { node: "22.0.0" }, pid: 1,
    exitCode: 0, cwd: () => __cwd,
    exit: (c) => { throw new __Exit(c === undefined ? (__process.exitCode || 0) : c); },
    stdout: { write: (s) => { __push(__out, __text(s)); return true; }, isTTY: false, columns: 80 },
    stderr: { write: (s) => { __push(__err, __text(s)); return true; }, isTTY: false, columns: 80 },
    stdin: { isTTY: false, setEncoding() {}, resume() { return this; }, on(ev, fn) { (__handlers[ev] = __handlers[ev] || []).push(fn); return this; } },
    nextTick: (f, ...a) => { Promise.resolve().then(() => f(...a)); }, on() { return this; }, memoryUsage: () => ({ rss: 0, heapUsed: 0 }),
  };
  const __module = { exports: {} };
  let __status = 0;
  try {
    await (async (console, process, require, __naelao_require, module, exports, __filename, __dirname) => {
      {
`;
const JS_EPILOGUE = String.raw`
      }
    })(__console, __process, __entryRequire, __entryRequire, __module, __module.exports, String((args.argv || [])[0] || "[eval]"), __path.dirname(__mainFile));
    for (const ev of ["data", "end", "close"]) for (const fn of (__handlers[ev] || [])) await fn(ev === "data" ? __stdin : undefined);
    __status = __process.exitCode || 0;
  } catch (e) {
    if (e instanceof __Exit) __status = Number(e.code) || 0;
    else { __push(__err, "Uncaught " + String(e && e.stack || e) + "\n"); __status = 1; }
  }
  const changed = {};
  for (const k of Object.keys(__files)) if (__orig[k] !== __files[k]) changed[k] = __files[k];
  for (const k of __deleted) if (!(k in __files)) changed[k] = null;
  return { exit_code: __status, stdout: __out.join(""), stderr: __err.join(""), files: changed };
}
`;

/**
 * Guest TS/JS source for `compileDynamicCode` / `runIsolate` (language "javascript") that runs `code` like `node`:
 * captured console, process.argv/exit/stdin shim, and a `require` that only serves fs, path, util and os over the
 * `files` map. Args: `{stdin, argv, files, cwd}`; result: `{exit_code, stdout, stderr, files}`.
 * Limitation: `import` declarations, dynamic `import()`, `eval`/`Function` and `require` of npm or native modules
 * are rejected by the guest compiler (`code_dependency_not_declared` / `code_dynamic_import_forbidden`) or throw
 * "Cannot find module"; `shouldEscalate` catches all of these so the command moves to the container.
 */
export function buildJsShellHarness(code: string, outputBytes = 1_048_576, modules: Record<string, string> = {}): string {
  const rewritten = code.replace(/\brequire\s*\(/g, "__naelao_require(");
  const factories = Object.entries(modules)
    .filter(([path]) => /\.(?:c?js|json)$/i.test(path))
    .map(([path, source]) => {
      const key = JSON.stringify(path);
      if (path.endsWith(".json")) return `__moduleFactories[${key}] = ${JSON.stringify(source)};`;
      const body = source.replace(/\brequire\s*\(/g, "__naelao_require(");
      return `__moduleFactories[${key}] = (module, exports, __naelao_require, __filename, __dirname) => {\n${body}\n};`;
    }).join("\n");
  return JS_PROLOGUE.replace("__LIMIT", String(outputBytes)).replace("__MODULE_FACTORIES", factories) + rewritten + JS_EPILOGUE;
}
