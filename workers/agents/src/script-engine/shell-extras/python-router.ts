/**
 * Deterministic tier routing for `python3` typed inside agent bash.
 *
 * `classifyPython` decides from the source alone whether a script fits the Python Worker isolate (CPython stdlib,
 * no processes, no sockets, no native extensions) or needs the project container. `shouldEscalate` recognises
 * isolate failures that a container can fix (missing module, unsupported syscall, limits) and never ordinary user
 * errors. `TierMemory` remembers outcomes per script so a script that already failed in the isolate goes straight
 * to the container next time.
 */

export type RuntimeTier = "isolate" | "container";
export interface TierDecision { tier: RuntimeTier; reason: string }

/** Top-level CPython 3.12 stdlib module names (sys.stdlib_module_names, public ones). */
export const PYTHON_STDLIB: ReadonlySet<string> = new Set(`__future__ _thread abc aifc antigravity argparse array ast asynchat asyncio asyncore atexit
audioop base64 bdb binascii bisect builtins bz2 cProfile calendar cgi cgitb chunk cmath cmd code codecs codeop collections
colorsys compileall concurrent configparser contextlib contextvars copy copyreg crypt csv ctypes curses dataclasses datetime
dbm decimal difflib dis doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions
ftplib functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib
imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap
marshal math mimetypes mmap modulefinder msilib msvcrt multiprocessing netrc nis nntplib nt ntpath nturl2path numbers opcode
operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath
pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random re readline reprlib resource
rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver
spwd sqlite3 sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable sys
sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading time timeit tkinter token tokenize
tomllib trace traceback tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uu uuid venv warnings
wave weakref webbrowser winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo`.split(/\s+/));

/** Stdlib modules that need processes, sockets, native libraries or a real filesystem: container only. */
const CONTAINER_ONLY_MODULES: ReadonlySet<string> = new Set([
  "subprocess", "multiprocessing", "socket", "ssl", "ctypes", "pty", "fcntl", "resource", "mmap", "venv", "ensurepip",
  "ftplib", "smtplib", "imaplib", "poplib", "telnetlib", "nntplib", "socketserver", "webbrowser", "tkinter", "turtle", "curses",
]);
const CONTAINER_ONLY_DOTTED: readonly string[] = ["urllib.request", "http.client", "http.server", "xmlrpc.client", "xmlrpc.server", "asyncio.subprocess", "concurrent.futures.process"];

export const MAX_ISOLATE_SOURCE_BYTES = 256 * 1024;

const IMPORT_RE = /(?:^|[;:])[ \t]*(?:import[ \t]+([^\n#;]+)|from[ \t]+(\.*[\w.]*)[ \t]+import\b(?:[ \t]+([A-Za-z_]\w*))?)/gm;
const DYNAMIC_IMPORT_RE = /(?:__import__|import_module)\s*\(\s*(["'])([\w.]+)\1/g;
const OS_PROCESS_RE = /\bos\s*\.\s*(?:system|popen|fork|forkpty|exec\w*|spawn\w*|startfile|kill|killpg)\b|\bfrom\s+os\s+import\b[^\n]*\b(?:system|popen|fork|forkpty|exec\w*|spawn\w*)\b/;
const DYNAMIC_OS_PROCESS_RE = /(?:__import__|import_module)\s*\(\s*(["'])os\1\s*\)\s*\.\s*(?:system|popen|fork|forkpty|exec\w*|spawn\w*|startfile|kill|killpg)\b/;
const DYNAMIC_CODE_RE = /\b(?:exec|eval|compile)\s*\(/;
const OS_MODULE_ALIAS_RE = /^\s*import\s+os\s+as\s+([A-Za-z_]\w*)/gm;
const PIP_RE = /\bpip\s+install\b|\bpip\.main\b|^[ \t]*(?:import|from)[ \t]+pip\b|-m[ \t]+pip\b|\bensurepip\b/m;

/** Dotted module names the source imports (statements and `__import__('x')` / `import_module('x')`). */
export function pythonImports(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    if (match[1]) {
      for (const part of match[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0]?.trim() ?? "";
        if (/^[A-Za-z_][\w.]*$/.test(name)) found.push(name);
      }
    } else if (match[2] && !match[2].startsWith(".")) {
      found.push(match[3] ? `${match[2]}.${match[3]}` : match[2]);
    }
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT_RE)) if (match[2]) found.push(match[2]);
  return found;
}

function moduleVerdict(name: string, local?: ReadonlySet<string>): string | undefined {
  const top = name.split(".")[0] ?? name;
  // A module that sits in the workspace beside the script is the person's own pure-Python code.
  if (local?.has(top)) return undefined;
  if (!PYTHON_STDLIB.has(top)) return `non-stdlib module ${top}`;
  if (CONTAINER_ONLY_MODULES.has(top)) return `${top} needs a process, socket or native library`;
  if (CONTAINER_ONLY_DOTTED.some((dotted) => name === dotted || name.startsWith(dotted + "."))) return `${name} needs network or processes`;
  return undefined;
}

/**
 * @param source Python source that will run.
 * @param argv   The raw `python3` command-line arguments (so `-m module` can be judged).
 */
export function classifyPython(source: string, argv: string[], localModules?: ReadonlySet<string>): TierDecision {
  if (new TextEncoder().encode(source).byteLength > MAX_ISOLATE_SOURCE_BYTES) return { tier: "container", reason: "script larger than 256 KB" };
  const dash = argv.indexOf("-m");
  const module = dash >= 0 ? argv[dash + 1] : undefined;
  if (module) {
    const verdict = moduleVerdict(module, localModules);
    if (verdict) return { tier: "container", reason: `-m ${module}: ${verdict}` };
  }
  for (const name of pythonImports(source)) {
    const verdict = moduleVerdict(name, localModules);
    if (verdict) return { tier: "container", reason: verdict };
  }
  const aliasedOsProcess = [...source.matchAll(OS_MODULE_ALIAS_RE)].some((match) => {
    const alias = match[1];
    return Boolean(alias && new RegExp(`\\b${alias}\\s*\\.\\s*(?:system|popen|fork|forkpty|exec\\w*|spawn\\w*|startfile|kill|killpg)\\b`).test(source));
  });
  if (OS_PROCESS_RE.test(source) || DYNAMIC_OS_PROCESS_RE.test(source) || aliasedOsProcess) return { tier: "container", reason: "spawns an OS process" };
  if (DYNAMIC_CODE_RE.test(source)) return { tier: "container", reason: "dynamic code cannot be analyzed safely" };
  if (PIP_RE.test(source)) return { tier: "container", reason: "uses pip" };
  if (/\b(?:ThreadPoolExecutor|ProcessPoolExecutor)\b/.test(source) || (source.match(/\bThread\s*\(/g)?.length ?? 0) >= 3)
    return { tier: "container", reason: "heavy threading" };
  return { tier: "isolate", reason: "pure stdlib script" };
}

const ESCALATION_PATTERNS: readonly RegExp[] = [
  /\b(?:ModuleNotFoundError|ImportError)\b/,
  /Error\b[^\n]*not supported|\bnot supported\b[^\n]*\bisolate\b|unsupported_dependency|\bFunction not implemented\b|\[Errno (?:38|52|58)\]/i,
  /isolate_memory/, /code_cancelled_or_timed_out/, /worker_loader_unavailable/, /python_wasm_unavailable/,
  /code_dependency_unavailable/, /code_dependency_not_declared/, /code_dynamic_import_forbidden/,
  /Cannot find module/, /code_loader_concurrency_limit/, /code_input_limit/, /code_source_limit/,
];

/** True when a failed isolate run should be retried in the container. Ordinary user errors never escalate. */
export function shouldEscalate(stderr: string, exitCode: number): boolean {
  if (exitCode === 0) return false;
  return ESCALATION_PATTERNS.some((pattern) => pattern.test(stderr));
}

/** Small LRU: script hash -> tier that last worked (or the tier a failed isolate run must be replaced by). */
export class TierMemory {
  private readonly entries = new Map<string, RuntimeTier>();
  constructor(private readonly capacity = 512) {}

  static async keyOf(source: string, salt = ""): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + source));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  get(key: string): RuntimeTier | undefined {
    const tier = this.entries.get(key);
    if (tier) { this.entries.delete(key); this.entries.set(key, tier); }
    return tier;
  }
  set(key: string, tier: RuntimeTier): void {
    this.entries.delete(key); this.entries.set(key, tier);
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value as string);
  }
  get size(): number { return this.entries.size; }
}

/** Process-wide memory used when the caller does not pass its own. */
export const sharedTierMemory = new TierMemory();
