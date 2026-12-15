/**
 * Tier 1 shell backed by the real `just-bash` interpreter (vercel-labs, Apache-2.0).
 *
 * Replaces the homemade `virtual-posix.ts` subset when `JUST_BASH_ENABLED="true"`. The interpreter runs
 * inside the Worker isolate (no container, no child process, no network). Everything it can touch is
 * funnelled through the same callbacks the old emulator used, so the existing guarantees hold:
 *
 *  - file reads/writes/deletes go through `read/list/write/remove` (R2 with optimistic SHA-256 hashes
 *    recorded at the first touch of a file, so a stale concurrent write conflicts at commit time);
 *  - every path is checked by `guard` (workspace scope, machine namespace, shell authorization);
 *  - writes are STAGED in memory and committed only after the script finished, so a script that turns
 *    out to need a native tool (unknown command) can be escalated to a container without half-applied
 *    writes, and a cancelled/timed-out script commits nothing;
 *  - platform CLI words (`naelao`, `api`, `fetch-md`, registered commands...) are registered as custom
 *    commands that call the same `resolve`/`cli` hooks first;
 *  - extras: `yq` (yaml/json/toml), `tar`/`zip`/`unzip` always; `curl` through the caller's SSRF-guarded
 *    egress; `python3`/`node`/`sqlite3`... through caller-supplied extension commands (V8 isolates, container
 *    escalation, Durable Object SQLite). Anything else (git, npm, native tools) is not registered, so the static
 *    analysis refuses the script and the caller escalates exactly as before.
 */
import type {
  Command,
  CpOptions,
  FileContent,
  FsStat,
  IFileSystem,
  MkdirOptions,
  RmOptions,
} from "just-bash/browser";
import { inspectMutation, type WriteGuardOptions } from "@naelao/security";
import type { VirtualCliDispatcher } from "./virtual-cli.js";
import { createTarCommand, createUnzipCommand, createZipCommand } from "./shell-extras/archive.js";
import { createCurlNetwork } from "./shell-extras/curl-network.js";
import { createYqCommand } from "./shell-extras/yq.js";
import type { VirtualFileSystem, VirtualPosixOptions, VirtualShellResult } from "./virtual-posix.js";

/** Same platform first words the old emulator accepted; registered capability commands are added by the caller. */
export const PLATFORM_COMMAND_NAMES: readonly string[] = [
  "api", "stripe", "gh", "r2", "resend", "twilio", "fetch-md",
  "naelao", "avos", "workflow", "schedule", "browse", "see", "runtime", "lsp",
  "phone", "mail", "conversation", "document", "knowledge", "attachment", "skill", "tool",
];
/** Native tools that can be hidden behind xargs/timeout/env/find -exec; seeing one means the script must escalate. */
const NATIVE_HINTS = new Set(["python", "python3", "node", "npm", "npx", "pnpm", "yarn", "pip", "pip3", "git", "curl", "wget", "make", "gcc", "ffmpeg", "convert", "pandoc", "sqlite3", "ruby", "perl", "php", "go", "cargo"]);

type JustBashModule = typeof import("just-bash/browser");
let loaded: Promise<JustBashModule> | undefined;
/** Dynamic import: runs that never use the shell do not evaluate the interpreter. python/js-exec/sqlite are not in this entry. */
const loadJustBash = (): Promise<JustBashModule> => (loaded ??= import("just-bash/browser"));
const PLATFORM_PATTERN = /^(?:ext|auto):[a-z][a-z0-9_-]*$/i;

/** Interpreter builtins (not in the command registry). `eval`, `source`, `.`, `bash`, `sh` are excluded: not analyzable. */
const SHELL_BUILTINS = new Set([
  ":", "[", "test", "cd", "export", "unset", "set", "read", "local", "declare", "typeset", "return", "exit", "shift",
  "trap", "type", "command", "builtin", "let", "readonly", "getopts", "break", "continue", "pushd", "popd", "dirs",
  "hash", "umask", "mapfile", "readarray", "shopt", "wait", "true", "false", "echo", "printf", "pwd", "alias", "unalias",
]);
const NOT_ANALYZABLE = new Set(["eval", "source", ".", "bash", "sh", "exec"]);
/** Commands whose arguments may name further commands; those names are authorized and checked too. */
const COMMAND_WRAPPERS = new Set(["xargs", "timeout", "env", "time", "command", "builtin", "nohup", "find"]);
const WRAPPER_VALUE_OPTIONS = new Set(["-I", "-d", "-n", "-P", "-s", "-E", "--delimiter", "--max-args", "--max-procs", "--replace", "--signal", "--kill-after"]);
const MAX_STAGED_BYTES = 8 * 1024 * 1024;

/** Find the executable hidden in a supported wrapper invocation; unknown literal words must fail closed. */
function wrappedExecutable(name: string, args: Array<string | null>): string | null {
  if (name === "find") return null;
  let index = 0;
  if (name === "timeout") {
    while (args[index]?.startsWith("-") && args[index] !== "-") {
      const option = args[index++]!;
      if (WRAPPER_VALUE_OPTIONS.has(option)) index++;
    }
    if (args[index] && !args[index]!.startsWith("-")) index++; // duration
  } else {
    while (args[index]?.startsWith("-") && args[index] !== "-") {
      const option = args[index++]!;
      if (WRAPPER_VALUE_OPTIONS.has(option)) index++;
    }
    if (name === "env") {
      while (args[index] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[index]!)) index++;
    }
  }
  const executable = args[index];
  return executable && !executable.startsWith("-") ? executable : null;
}

const justBashNames = (mod: JustBashModule) => new Set(mod.getCommandNames().filter((name) => !NOT_ANALYZABLE.has(name)));
type DefineCommand = JustBashModule["defineCommand"];
/** Extension commands supplied by the host. `markExternal` must be called before any durable/remote effect. */
export type JustBashExtensionCommands = (defineCommand: DefineCommand, markExternal: () => void, flush: () => Promise<void>) => Command[];
const builtinExtras = (define: DefineCommand): Command[] => [createYqCommand(define), createTarCommand(define), createZipCommand(define), createUnzipCommand(define)];
/** Names of the always-on extras plus host extensions, for static analysis. */
export async function justBashExtraNames(extensions?: JustBashExtensionCommands): Promise<string[]> {
  const mod = await loadJustBash();
  return [...builtinExtras(mod.defineCommand), ...(extensions?.(mod.defineCommand, () => undefined, async () => undefined) ?? [])].map((command) => command.name);
}

export function justBashEnabled(flag: unknown): boolean {
  return flag === true || flag === "true";
}

type AstNode = { type?: string; [key: string]: unknown };
function literalWord(word: unknown): string | null {
  const parts = (word as { parts?: AstNode[] } | null | undefined)?.parts;
  if (!Array.isArray(parts)) return null;
  let out = "";
  for (const part of parts) {
    if (part.type === "Literal" || part.type === "SingleQuoted" || part.type === "Escaped") out += String(part.value ?? "");
    else if (part.type === "Glob" && (part.pattern === "[" || part.pattern === "[[")) out += String(part.pattern);
    else if (part.type === "DoubleQuoted") {
      const inner = literalWord(part);
      if (inner === null) return null;
      out += inner;
    } else return null;
  }
  return out;
}

export interface JustBashAnalysis {
  runnable: boolean;
  reason?: string;
  /** Distinct literal command names, in first-seen order (including names passed to wrappers such as xargs). */
  commands: string[];
}

/** Static pre-flight: can every literal command in this script run inside just-bash (or the platform CLI layer)? */
export async function analyzeJustBashCommand(command: string, isPlatform: (name: string) => boolean = () => false, extraNames: readonly string[] = []): Promise<JustBashAnalysis> {
  const mod = await loadJustBash();
  const known = justBashNames(mod);
  for (const name of [...builtinExtras(mod.defineCommand).map((c) => c.name), ...extraNames]) known.add(name);
  const commands: string[] = [];
  const functions = new Set<string>();
  let failure: string | undefined;
  const bash = new mod.Bash({ cwd: "/workspace" });
  bash.registerTransformPlugin({
    name: "naelao-command-scan",
    transform(context) {
      const simple: Array<{ name: string | null; dynamic: boolean; args: Array<string | null> }> = [];
      const visit = (node: unknown): void => {
        if (Array.isArray(node)) return node.forEach(visit);
        if (!node || typeof node !== "object") return;
        const item = node as AstNode;
        if (item.type === "FunctionDef" && typeof item.name === "string") functions.add(item.name);
        if (item.type === "SimpleCommand") {
          const hasName = item.name !== null && item.name !== undefined;
          const name = hasName ? literalWord(item.name) : null;
          simple.push({ name, dynamic: hasName && name === null, args: ((item.args as unknown[]) ?? []).map(literalWord) });
        }
        Object.values(item).forEach(visit);
      };
      visit(context.ast);
      for (const entry of simple) {
        if (entry.dynamic) { failure ??= "dynamic_command_name"; continue; }
        if (entry.name === null) continue;
        const names = [entry.name];
        if (COMMAND_WRAPPERS.has(entry.name)) {
          // `find -exec` can evaluate a variable or other dynamic word as the command, which
          // bypasses the literal child-name scan below. It has no read-only use for planners;
          // let the normal native-command path handle it in worker contexts.
          if (entry.name === "find" && entry.args.some((arg) => arg === "-exec" || arg === "-execdir")) {
            failure ??= "find_exec_not_analyzable";
          }
          const executable = wrappedExecutable(entry.name, entry.args);
          if (executable) names.push(executable);
        }
        for (const name of names) if (!commands.includes(name)) commands.push(name);
      }
      return { ast: context.ast };
    },
  });
  try { bash.transform(command); } catch (error) {
    return { runnable: false, reason: `parse_error:${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`, commands };
  }
  if (failure) return { runnable: false, reason: failure, commands };
  for (const name of commands) {
    if (functions.has(name) || SHELL_BUILTINS.has(name) || known.has(name) || PLATFORM_COMMAND_NAMES.includes(name) || PLATFORM_PATTERN.test(name) || isPlatform(name)) continue;
    return { runnable: false, reason: `command_not_available:${name}`, commands };
  }
  return { runnable: true, commands };
}

// ---------------------------------------------------------------------------------------------
// Filesystem adapter
// ---------------------------------------------------------------------------------------------

const fsError = (code: string, text: string, path: string) => Object.assign(new Error(`${code}: ${text}, '${path}'`), { code });
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const utf8 = new TextEncoder();

function canonical(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return out.join("/");
}

/** Text, or raw bytes when the workspace io can store binary (archives, images...). */
type Content = string | Uint8Array;
const size = (value: Content) => typeof value === "string" ? utf8.encode(value).byteLength : value.byteLength;
const lenient = new TextDecoder();

export type WorkspaceGuard = (path: string, access: "read" | "write") => Promise<void>;

/** Flat-key (R2) workspace presented as a POSIX tree. Directories are implicit; writes are staged until {@link commit}. */
export class StagedWorkspaceFs implements IFileSystem {
  private readonly original: Set<string>;
  private readonly present: Set<string>;
  private readonly overlay = new Map<string, Content | null>();
  private readonly cache = new Map<string, Content>();
  private readonly touched = new Set<string>();
  private readonly dirs = new Set<string>();
  private stagedBytes = 0;
  private readonly mtime = new Date();

  private constructor(private readonly io: VirtualFileSystem, private readonly guard: WorkspaceGuard, paths: string[]) {
    this.original = new Set(paths);
    this.present = new Set(paths);
  }

  static async create(io: VirtualFileSystem, guard: WorkspaceGuard): Promise<StagedWorkspaceFs> {
    return new StagedWorkspaceFs(io, guard, (await io.list()).map((path) => canonical(path)));
  }

  get stagedChanges(): number { return this.overlay.size; }

  private rel(path: string): string {
    if (path.includes("\0")) throw fsError("EINVAL", "invalid path", path);
    return canonical(path);
  }
  private isDir(rel: string): boolean {
    if (rel === "" || this.dirs.has(rel)) return true;
    const prefix = `${rel}/`;
    for (const file of this.present) if (file.startsWith(prefix)) return true;
    return false;
  }
  private under(rel: string): string[] {
    const prefix = rel === "" ? "" : `${rel}/`;
    return [...this.present].filter((file) => file.startsWith(prefix));
  }
  /** Capture the R2 hash the first time a script touches an existing file (optimistic concurrency baseline). */
  private async baseline(rel: string): Promise<void> {
    if (this.touched.has(rel)) return;
    this.touched.add(rel);
    if (this.original.has(rel)) {
      await this.guard(rel, "read");
      this.cache.set(rel, (await this.load(rel)) ?? "");
    }
  }
  private async load(rel: string): Promise<Content | undefined> {
    return this.io.readBytes ? await this.io.readBytes(rel) : await this.io.read(rel);
  }

  /** Scope/namespace denial wins over ENOENT, so a worker cannot probe for files it was not granted. */
  private async denyIfOutOfScope(rel: string): Promise<void> {
    if (rel !== "" && !this.present.has(rel) && !this.isDir(rel)) await this.guard(rel, "read");
  }

  async readFile(path: string): Promise<string> {
    const value = await this.readRaw(path);
    if (typeof value === "string") return value;
    try { return strictUtf8.decode(value); } catch { return lenient.decode(value); }
  }
  private async readRaw(path: string): Promise<Content> {
    const rel = this.rel(path);
    await this.denyIfOutOfScope(rel);
    if (this.isDir(rel) && !this.present.has(rel)) throw fsError("EISDIR", "illegal operation on a directory, read", path);
    if (!this.present.has(rel)) throw fsError("ENOENT", "no such file or directory, open", path);
    if (this.overlay.has(rel)) return this.overlay.get(rel) as Content;
    const cached = this.cache.get(rel);
    if (cached !== undefined) return cached;
    await this.guard(rel, "read");
    const value = await this.load(rel);
    this.touched.add(rel);
    if (value === undefined) throw fsError("ENOENT", "no such file or directory, open", path);
    this.cache.set(rel, value);
    return value;
  }
  async readFileBuffer(path: string): Promise<Uint8Array> {
    const value = await this.readRaw(path);
    return typeof value === "string" ? utf8.encode(value) : value;
  }

  private async stage(path: string, rel: string, text: Content): Promise<void> {
    if (rel === "" || (this.isDir(rel) && !this.present.has(rel))) throw fsError("EISDIR", "illegal operation on a directory, open", path);
    await this.guard(rel, "write");
    await this.baseline(rel);
    const previous = this.overlay.get(rel);
    this.stagedBytes += size(text) - (previous === undefined || previous === null ? 0 : size(previous));
    if (this.stagedBytes > MAX_STAGED_BYTES) throw fsError("ENOSPC", "workspace write budget exceeded for one command", path);
    this.overlay.set(rel, text);
    this.present.add(rel);
  }
  private text(content: FileContent, path: string): Content {
    if (typeof content === "string") return content;
    try { return strictUtf8.decode(content); } catch {
      if (this.io.writeBytes) return content instanceof Uint8Array ? content : new Uint8Array(content as ArrayBufferLike);
      throw fsError("EINVAL", "binary content cannot be written to the text workspace from Tier 1; use a container tier", path); }
  }
  async writeFile(path: string, content: FileContent): Promise<void> { await this.stage(path, this.rel(path), this.text(content, path)); }
  async appendFile(path: string, content: FileContent): Promise<void> {
    const rel = this.rel(path);
    const existing = this.present.has(rel) ? await this.readRaw(path) : "";
    const added = this.text(content, path);
    if (typeof existing === "string" && typeof added === "string") return this.stage(path, rel, existing + added);
    const left = typeof existing === "string" ? utf8.encode(existing) : existing, right = typeof added === "string" ? utf8.encode(added) : added;
    const joined = new Uint8Array(left.byteLength + right.byteLength); joined.set(left); joined.set(right, left.byteLength);
    await this.stage(path, rel, joined);
  }

  async exists(path: string): Promise<boolean> { const rel = this.rel(path); await this.denyIfOutOfScope(rel); return this.present.has(rel) || this.isDir(rel); }
  private async statOf(path: string): Promise<FsStat> {
    const rel = this.rel(path);
    if (this.present.has(rel)) {
      return { isFile: true, isDirectory: false, isSymbolicLink: false, mode: 0o644, size: utf8.encode(await this.readFile(path)).byteLength, mtime: this.mtime };
    }
    if (this.isDir(rel)) return { isFile: false, isDirectory: true, isSymbolicLink: false, mode: 0o755, size: 0, mtime: this.mtime };
    await this.denyIfOutOfScope(rel);
    throw fsError("ENOENT", "no such file or directory, stat", path);
  }
  stat(path: string): Promise<FsStat> { return this.statOf(path); }
  lstat(path: string): Promise<FsStat> { return this.statOf(path); }

  async mkdir(path: string, options?: MkdirOptions): Promise<void> {
    const rel = this.rel(path);
    if (this.present.has(rel)) throw fsError("EEXIST", "file already exists", path);
    if (this.isDir(rel)) { if (options?.recursive) return; throw fsError("EEXIST", "file already exists", path); }
    const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    if (!options?.recursive && !this.isDir(parent)) throw fsError("ENOENT", "no such file or directory, mkdir", path);
    const parts = rel.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      if (this.present.has(prefix)) throw fsError("ENOTDIR", "not a directory, mkdir", path);
      this.dirs.add(prefix);
    }
  }

  async readdir(path: string): Promise<string[]> {
    const rel = this.rel(path);
    if (this.present.has(rel)) throw fsError("ENOTDIR", "not a directory, scandir", path);
    if (!this.isDir(rel)) throw fsError("ENOENT", "no such file or directory, scandir", path);
    const prefix = rel === "" ? "" : `${rel}/`;
    const names = new Set<string>();
    for (const entry of [...this.present, ...this.dirs]) if (entry.startsWith(prefix) && entry !== rel) names.add(entry.slice(prefix.length).split("/")[0]!);
    return [...names].sort();
  }

  private async drop(path: string, rel: string): Promise<void> {
    await this.guard(rel, "write");
    await this.baseline(rel);
    this.present.delete(rel);
    this.overlay.set(rel, null);
  }
  async rm(path: string, options?: RmOptions): Promise<void> {
    const rel = this.rel(path);
    if (rel === "") throw fsError("EPERM", "refusing to remove the workspace root", path);
    if (this.present.has(rel)) return this.drop(path, rel);
    if (!this.isDir(rel)) { if (options?.force) return; throw fsError("ENOENT", "no such file or directory, rm", path); }
    if (!options?.recursive) throw fsError("EISDIR", "is a directory, rm", path);
    for (const file of this.under(rel)) await this.drop(file, file);
    for (const dir of [...this.dirs]) if (dir === rel || dir.startsWith(`${rel}/`)) this.dirs.delete(dir);
  }
  async cp(src: string, dest: string, options?: CpOptions): Promise<void> {
    const from = this.rel(src), to = this.rel(dest);
    if (this.present.has(from)) return this.stage(dest, to, await this.readRaw(src));
    if (!this.isDir(from)) throw fsError("ENOENT", "no such file or directory, cp", src);
    if (!options?.recursive) throw fsError("EISDIR", "is a directory, cp", src);
    if (to === from || to.startsWith(`${from}/`)) throw fsError("EINVAL", "cannot copy a directory into itself", dest);
    for (const file of this.under(from)) await this.stage(dest, `${to}${file.slice(from.length)}`, await this.readRaw(`/${file}`));
    this.dirs.add(to);
  }
  async mv(src: string, dest: string): Promise<void> {
    const from = this.rel(src), to = this.rel(dest);
    if (from === to) return;
    await this.cp(src, dest, { recursive: true });
    await this.rm(src, { recursive: true });
  }

  resolvePath(base: string, path: string): string { return `/${canonical(path.startsWith("/") ? path : `${base}/${path}`)}`; }
  getAllPaths(): string[] { return [...this.present, ...this.dirs].map((path) => `/${path}`); }
  async chmod(): Promise<void> { /* modes are not persisted */ }
  async utimes(): Promise<void> { /* times are not persisted */ }
  async symlink(_target: string, linkPath: string): Promise<void> { throw fsError("ENOSYS", "symbolic links are not supported in the workspace", linkPath); }
  async link(_existing: string, newPath: string): Promise<void> { throw fsError("ENOSYS", "hard links are not supported in the workspace", newPath); }
  async readlink(path: string): Promise<string> { throw fsError("EINVAL", "not a symbolic link", path); }
  async realpath(path: string): Promise<string> {
    if (!await this.exists(path)) throw fsError("ENOENT", "no such file or directory, realpath", path);
    return `/${this.rel(path)}`;
  }

  /** Commit staged writes now (before a container step reads the workspace) and forget cached contents, which
   * the container may change; later reads in the same script go back to the store. */
  async flush(): Promise<void> {
    await this.commit();
    this.cache.clear();
    this.touched.clear();
    const paths = (await this.io.list()).map((path) => canonical(path));
    this.original.clear(); this.present.clear();
    for (const path of paths) { this.original.add(path); this.present.add(path); }
  }

  /** Persist staged changes through the original callbacks (R2 CAS + hashes live there). */
  async commit(): Promise<void> {
    for (const [rel, value] of this.overlay) {
      if (value === null) {
        if (!this.original.has(rel)) continue;
        if (!this.io.remove) throw new Error("filesystem_remove_unavailable");
        await this.io.remove(rel);
      } else if (typeof value !== "string") {
        if (!this.io.writeBytes) throw new Error("filesystem_binary_write_unavailable");
        await this.io.writeBytes(rel, value);
      } else {
        if (!this.io.write) throw new Error("filesystem_write_unavailable");
        await this.io.write(rel, value);
      }
    }
    this.overlay.clear();
  }
}

// ---------------------------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------------------------

export interface JustBashOptions extends Pick<VirtualPosixOptions, "cli" | "environment" | "signal" | "deadline" | "maxOutputBytes" | "authorize" | "resolve"> {
  cwd?: string;
  onState?: (state: { cwd: string; environment: Record<string, string> }) => void;
  writeGuard?: WriteGuardOptions;
  /** Extra first words handled by `resolve` (e.g. registered capability commands). */
  isPlatformCommand?: (name: string) => boolean;
  guard?: WorkspaceGuard;
  /** SSRF-guarded egress for `curl`. Without it curl is not available and scripts using it escalate. */
  egress?: (request: Request) => Promise<Response>;
  /** Host extension commands (python3/node via isolates, sqlite3 via Durable Objects...). */
  extensions?: JustBashExtensionCommands;
  /** Called with the reason whenever the shell hands the script back to the caller (returns null). */
  onFallback?: (reason: string) => void;
}

export interface JustBashResult extends VirtualShellResult {
  /** True when a platform command (API call, worker delegation...) already ran, so the script cannot be re-run elsewhere. */
  external_effects: boolean;
}

const NOT_FOUND = /^bash: ([^\s:]+): command not found$/m;
const decodeStdin = (stdin: string) => { try { return strictUtf8.decode(Uint8Array.from(String(stdin), (char) => char.charCodeAt(0) & 0xff)); } catch { return String(stdin); } };

/**
 * Runs `command` in just-bash. Returns `null` when the script cannot be run here (an unavailable command, or an
 * unknown command discovered at run time before any external effect): the caller escalates exactly as it does today.
 */
export async function executeJustBash(command: string, io: VirtualFileSystem, options: JustBashOptions = {}): Promise<JustBashResult | null> {
  const isPlatform = (name: string) => PLATFORM_COMMAND_NAMES.includes(name) || PLATFORM_PATTERN.test(name) || options.isPlatformCommand?.(name) === true;
  const mod = await loadJustBash();
  const extensionNames = options.extensions ? await justBashExtraNames(options.extensions) : [];
  // curl is only registered by just-bash when a network config is passed; without egress the script escalates.
  const analysis = await analyzeJustBashCommand(command, isPlatform, options.egress ? [...extensionNames, "curl"] : extensionNames);
  if (!analysis.runnable) { options.onFallback?.(analysis.reason ?? "not_runnable"); return null; }

  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  const timer = options.deadline === undefined ? undefined : setTimeout(abort, Math.max(0, options.deadline - Date.now()));
  const events: NonNullable<VirtualShellResult["events"]> = [];
  const max = Math.max(1, options.maxOutputBytes ?? 65_536);
  const limit = (value: string) => {
    const bytes = utf8.encode(value);
    if (bytes.length <= max) return value;
    events.push({ type: "output_limit", name: "stdout/stderr", data: { bytes: bytes.length, max } });
    return new TextDecoder().decode(bytes.subarray(0, max));
  };
  let external = false;
  try {
    // First awaited operation: no filesystem/API handler runs before the mutation guard.
    if (options.writeGuard) await inspectMutation(command, { ...options.writeGuard, kind: "shell" });
    for (const name of analysis.commands) {
      if (options.authorize && !await options.authorize({ kind: "command", name })) throw new Error(`shell_permission_denied:${name}`);
    }
    // just-bash rewrites filesystem exceptions into generic messages, so remember the first policy denial and
    // report it verbatim (and commit nothing) once the script returns.
    let denial: Error | undefined;
    const guard: WorkspaceGuard = async (path, access) => {
      try {
        if (controller.signal.aborted) throw new Error("shell_cancelled_or_deadline_exceeded");
        await options.guard?.(path, access);
        if (options.authorize && !await options.authorize({ kind: "file", name: path, access })) throw new Error(`shell_permission_denied:${path}`);
      } catch (error) {
        denial ??= error instanceof Error ? error : new Error(String(error));
        throw error;
      }
    };
    const workspace = await StagedWorkspaceFs.create(io, guard);
    const fs = new mod.MountableFs({ base: new mod.InMemoryFs() });
    fs.mount("/workspace", workspace);

    const platformNames = new Set(analysis.commands.filter(isPlatform));
    const custom: Command[] = [...platformNames].map((name) => mod.defineCommand(name, async (args, context) => {
      const words = [name, ...args];
      const input = decodeStdin(context.stdin as unknown as string);
      external = true;
      try {
        const resolved = await options.resolve?.(words, input, { signal: controller.signal, environment: Object.fromEntries(context.env) });
        const value = resolved ?? await options.cli?.execute(words, input);
        if (!value) return { stdout: "", stderr: `${name}: unsupported platform command\n`, exitCode: 1 };
        events.push({ type: "command", name, data: { exit_code: value.exit_code } }, ...((value as VirtualShellResult).events ?? []));
        const stdout = value.stdout && !value.stdout.endsWith("\n") ? `${value.stdout}\n` : value.stdout ?? "";
        return { stdout, stderr: value.stderr ? `${value.stderr}\n` : "", exitCode: value.exit_code };
      } catch (error) {
        return { stdout: "", stderr: `${name}: ${error instanceof Error ? error.message : String(error)}\n`, exitCode: 1 };
      }
    }));

    const markExternal = () => { external = true; };
    const extras = [...builtinExtras(mod.defineCommand), ...(options.extensions?.(mod.defineCommand, markExternal, () => workspace.flush()) ?? [])];
    const egress = options.egress;
    const bash = new mod.Bash({
      fs,
      cwd: options.cwd ?? "/workspace",
      env: { ...(options.environment ?? {}), HOME: "/workspace" },
      customCommands: [...extras, ...custom],
      ...(egress ? { network: createCurlNetwork(async (request) => { markExternal(); return egress(request); }) } : {}),
      executionLimits: { maxCommandCount: 5_000, maxLoopIterations: 20_000 },
    });
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error("shell_cancelled_or_deadline_exceeded")), { once: true });
    });
    const result = await Promise.race([bash.exec(command, { signal: controller.signal, rawScript: true }), cancelled]);
    if (controller.signal.aborted) throw new Error("shell_cancelled_or_deadline_exceeded");

    // A command we could not see statically (command substitution inside a heredoc, `xargs foo`...) was missing:
    // nothing was committed and no external effect happened yet, so the container tier can take over safely.
    if (denial) throw denial;
    if (!external && NOT_FOUND.test(result.stderr)) { options.onFallback?.(`runtime_${NOT_FOUND.exec(result.stderr)?.[0] ?? "not_found"}`); return null; }

    const resultEnvironment = result.env ?? bash.getEnv();
    options.onState?.({ cwd: resultEnvironment.PWD ?? bash.getCwd(), environment: resultEnvironment });

    // A normal nonzero shell result is a failed mutation too. Return the bounded error for the
    // caller, but keep the staged overlay private so it cannot publish partial work.
    if (result.exitCode !== 0) {
      return {
        exit_code: result.exitCode,
        stdout: limit(result.stdout),
        ...(result.stderr ? { stderr: limit(result.stderr) } : {}),
        ...(events.length ? { events: [...events] } : {}),
        external_effects: external,
      };
    }

    await workspace.commit();
    const stderr = limit(result.stderr);
    return {
      exit_code: result.exitCode,
      stdout: limit(result.stdout),
      ...(stderr ? { stderr } : {}),
      ...(events.length ? { events } : {}),
      external_effects: external,
    };
  } catch (error) {
    return {
      exit_code: controller.signal.aborted ? 130 : 1,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      external_effects: external,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
}
