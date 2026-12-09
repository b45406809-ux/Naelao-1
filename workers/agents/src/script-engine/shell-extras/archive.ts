/**
 * `tar`, `zip` and `unzip` for the just-bash shell. Pure JS (own ustar reader/writer, `fflate` for zip,
 * Compression/DecompressionStream for gzip); every file access goes through `ctx.fs`.
 *
 * Limits: 64 MB total (extracted/archived), 10k entries. Extraction rejects absolute paths and `..` traversal.
 */
import type { Command, CommandContext, ExecResult, IFileSystem } from "just-bash/browser";
import { unzipSync, zipSync, type Zippable } from "fflate";

type DefineCommand = typeof import("just-bash/browser").defineCommand;

export const ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;
export const ARCHIVE_MAX_ENTRIES = 10_000;

class ArchiveError extends Error {}
const enc = new TextEncoder();
const dec = new TextDecoder();

const fromLatin1 = (value: string): Uint8Array => Uint8Array.from(value, (c) => c.charCodeAt(0) & 0xff);
function toLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}
const binaryResult = (bytes: Uint8Array, stderr = ""): ExecResult => ({
  stdout: toLatin1(bytes), stderr, exitCode: 0, stdoutKind: "bytes", stdoutEncoding: "binary",
});
const ok = (stdout: string, stderr = ""): ExecResult => ({ stdout, stderr, exitCode: 0 });
const failure = (cmd: string, error: unknown, exitCode = 2): ExecResult => ({
  stdout: "", stderr: `${cmd}: ${error instanceof Error ? error.message : String(error)}\n`, exitCode,
});

/** Normalized relative path or throws for absolute / traversal / NUL names. */
export function safeRelativePath(name: string): string {
  const parts = name.replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== ".");
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) throw new ArchiveError(`refusing absolute path '${name}'`);
  if (name.includes("\0") || parts.includes("..")) throw new ArchiveError(`refusing path outside extraction directory '${name}'`);
  return parts.join("/");
}

export class Budget {
  bytes = 0;
  entries = 0;
  add(size: number): void {
    this.bytes += size;
    if (++this.entries > ARCHIVE_MAX_ENTRIES) throw new ArchiveError(`too many entries (max ${ARCHIVE_MAX_ENTRIES})`);
    if (this.bytes > ARCHIVE_MAX_BYTES) throw new ArchiveError(`archive too large (max ${ARCHIVE_MAX_BYTES / 1024 / 1024} MB)`);
  }
}

async function streamBytes(input: Uint8Array, transform: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array> {
  const reader = new Blob([input as unknown as ArrayBuffer]).stream().pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { await reader.cancel(); throw new ArchiveError(`archive too large (max ${limit / 1024 / 1024} MB)`); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}
const gzip = (data: Uint8Array) => streamBytes(data, new CompressionStream("gzip"), ARCHIVE_MAX_BYTES + 1024 * 1024);
const gunzip = (data: Uint8Array) => streamBytes(data, new DecompressionStream("gzip"), ARCHIVE_MAX_BYTES + 1024 * 1024);
const isGzip = (data: Uint8Array) => data.length > 2 && data[0] === 0x1f && data[1] === 0x8b;

export interface Entry { name: string; dir: boolean; data: Uint8Array; mode: number; mtime: number }

/** Collects `rel` (and, for directories, everything below it) in the order tar/zip would. */
async function collect(fs: IFileSystem, abs: string, rel: string, recursive: boolean, budget: Budget, out: Entry[], skip: Set<string>, note: string[]): Promise<void> {
  if (skip.has(abs)) return;
  const st = await fs.lstat(abs);
  const mtime = Math.floor(st.mtime.getTime() / 1000);
  if (st.isSymbolicLink) { note.push(`skipping symlink '${rel}'`); return; }
  if (st.isDirectory) {
    budget.add(0);
    out.push({ name: `${rel.replace(/\/+$/, "")}/`, dir: true, data: new Uint8Array(0), mode: st.mode & 0o7777 || 0o755, mtime });
    if (!recursive) return;
    for (const child of (await fs.readdir(abs)).sort()) await collect(fs, fs.resolvePath(abs, child), `${rel.replace(/\/+$/, "")}/${child}`, true, budget, out, skip, note);
    return;
  }
  if (!st.isFile) return;
  budget.add(st.size);
  out.push({ name: rel, dir: false, data: await fs.readFileBuffer(abs), mode: st.mode & 0o7777 || 0o644, mtime });
}

async function writeExtracted(fs: IFileSystem, root: string, name: string, dir: boolean, data: Uint8Array, overwrite = true): Promise<boolean> {
  const rel = safeRelativePath(name);
  if (!rel) return false;
  const target = fs.resolvePath(root, rel);
  if (dir) { await fs.mkdir(target, { recursive: true }); return true; }
  if (!overwrite && (await fs.exists(target))) return false;
  await fs.mkdir(fs.resolvePath(target, ".."), { recursive: true });
  await fs.writeFile(target, data);
  return true;
}

// ───────────────────────────── tar ─────────────────────────────

const octal = (value: number, length: number) => enc.encode(value.toString(8).padStart(length - 1, "0") + "\0");
function tarHeader(name: string, size: number, mode: number, mtime: number, type: string): Uint8Array {
  const block = new Uint8Array(512);
  block.set(enc.encode(name).subarray(0, 100), 0);
  block.set(octal(mode, 8), 100);
  block.set(octal(0, 8), 108);
  block.set(octal(0, 8), 116);
  block.set(octal(size, 12), 124);
  block.set(octal(mtime, 12), 136);
  block.fill(0x20, 148, 156);
  block[156] = type.charCodeAt(0);
  block.set(enc.encode("ustar\0" + "00"), 257);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.set(enc.encode(sum.toString(8).padStart(6, "0") + "\0 "), 148);
  return block;
}
const padded = (data: Uint8Array) => { const out = new Uint8Array(Math.ceil(data.length / 512) * 512); out.set(data); return out; };

export function buildTar(entries: Entry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    if (nameBytes.length > 100) { // GNU long-name record
      const long = new Uint8Array(nameBytes.length + 1);
      long.set(nameBytes);
      parts.push(tarHeader("././@LongLink", long.length, 0, 0, "L"), padded(long));
    }
    parts.push(tarHeader(entry.name, entry.data.length, entry.mode, entry.mtime, entry.dir ? "5" : "0"));
    if (!entry.dir) parts.push(padded(entry.data));
  }
  parts.push(new Uint8Array(1024));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

const cString = (bytes: Uint8Array) => { const end = bytes.indexOf(0); return dec.decode(end < 0 ? bytes : bytes.subarray(0, end)); };
function parseOctal(bytes: Uint8Array): number {
  if ((bytes[0] ?? 0) & 0x80) throw new ArchiveError("unsupported base-256 tar number");
  const text = cString(bytes).trim();
  const value = text ? Number.parseInt(text, 8) : 0;
  if (!Number.isFinite(value) || value < 0) throw new ArchiveError("corrupt tar header");
  return value;
}
function parsePax(data: Uint8Array): Record<string, string> {
  const text = dec.decode(data);
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = line.match(/^\d+ ([^=]+)=(.*)$/);
    if (match) out[match[1] ?? ""] = match[2] ?? "";
  }
  return out;
}

interface TarMember { name: string; dir: boolean; data: Uint8Array; mode: number; mtime: number }
/** Streaming-free parse with limits enforced before any member body is copied. */
export function parseTar(archive: Uint8Array, budget: Budget): TarMember[] {
  const members: TarMember[] = [];
  let pos = 0;
  let longName: string | undefined;
  if (archive.length > 0 && archive.length < 512) throw new ArchiveError("This does not look like a tar archive");
  let pax: Record<string, string> = {};
  while (pos + 512 <= archive.length) {
    const header = archive.subarray(pos, pos + 512);
    if (header.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i] ?? 0;
    if (sum !== parseOctal(header.subarray(148, 156))) throw new ArchiveError("corrupt tar header (bad checksum)");
    let name = cString(header.subarray(0, 100));
    if (cString(header.subarray(257, 262)) === "ustar") {
      const prefix = cString(header.subarray(345, 500));
      if (prefix) name = `${prefix}/${name}`;
    }
    const type = String.fromCharCode(header[156] || 0x30);
    let size = parseOctal(header.subarray(124, 136));
    if (pax.size) size = Number(pax.size);
    pos += 512;
    if (!Number.isSafeInteger(size) || pos + size > archive.length) throw new ArchiveError("unexpected end of tar archive");
    const body = archive.subarray(pos, pos + size);
    pos += Math.ceil(size / 512) * 512;
    if (type === "L") { longName = cString(body); continue; }
    if (type === "x") { pax = parsePax(body); continue; }
    if (type === "g" || type === "K") continue;
    name = pax.path ?? longName ?? name;
    pax = {};
    longName = undefined;
    if (type === "5" || (type === "0" || type === "7") && name.endsWith("/")) {
      budget.add(0);
      members.push({ name, dir: true, data: new Uint8Array(0), mode: parseOctal(header.subarray(100, 108)), mtime: parseOctal(header.subarray(136, 148)) });
    } else if (type === "0" || type === "7") {
      budget.add(size);
      members.push({ name, dir: false, data: body, mode: parseOctal(header.subarray(100, 108)), mtime: parseOctal(header.subarray(136, 148)) });
    } // links, devices, fifos: ignored
  }
  return members;
}

const TAR_USAGE = "Usage: tar -c|-x|-t [-z] [-v] [-f FILE|-] [-C DIR] [PATH...]";

async function runTar(args: string[], ctx: CommandContext): Promise<ExecResult> {
  let mode: "c" | "x" | "t" | undefined;
  let file: string | undefined, dir: string | undefined;
  let useGzip = false, verbose = false;
  const paths: string[] = [];
  const takeValue = (i: number, what: string): string => {
    const value = args[i];
    if (value === undefined) throw new ArchiveError(`option requires an argument -- '${what}'`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    let arg = args[i] ?? "";
    if (i === 0 && !arg.startsWith("-") && /^[cxtzvfC]+$/.test(arg)) arg = `-${arg}`; // old style `tar czf x`
    if (arg === "--") { paths.push(...args.slice(i + 1)); break; }
    if (arg.startsWith("--")) {
      const [flag, inline] = arg.split(/=(.*)/s, 2);
      if (flag === "--create") mode = "c"; else if (flag === "--extract" || flag === "--get") mode = "x"; else if (flag === "--list") mode = "t";
      else if (flag === "--gzip" || flag === "--gunzip") useGzip = true; else if (flag === "--verbose") verbose = true;
      else if (flag === "--file") file = inline ?? takeValue(++i, "f"); else if (flag === "--directory") dir = inline ?? takeValue(++i, "C");
      else throw new ArchiveError(`unrecognized option '${arg}'\n${TAR_USAGE}`);
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (const flag of arg.slice(1)) {
        if (flag === "c" || flag === "x" || flag === "t") mode = flag; else if (flag === "z") useGzip = true; else if (flag === "v") verbose = true;
        else if (flag === "f") file = takeValue(++i, "f"); else if (flag === "C") dir = takeValue(++i, "C");
        else throw new ArchiveError(`invalid option -- '${flag}'\n${TAR_USAGE}`);
      }
    } else paths.push(arg);
  }
  if (!mode) throw new ArchiveError(`you must specify one of -c, -x or -t\n${TAR_USAGE}`);
  const { fs } = ctx;
  const root = dir ? fs.resolvePath(ctx.cwd, dir) : ctx.cwd;
  const archivePath = file && file !== "-" ? fs.resolvePath(ctx.cwd, file) : undefined;
  const log: string[] = [];

  if (mode === "c") {
    if (paths.length === 0) throw new ArchiveError("cowardly refusing to create an empty archive");
    const entries: Entry[] = [];
    const budget = new Budget();
    const notes: string[] = [];
    for (const raw of paths) {
      const stripped = raw.replace(/^\/+/, "");
      if (stripped !== raw) notes.push("Removing leading `/' from member names");
      const rel = stripped.replace(/^(\.\/)+/, "") || ".";
      await collect(fs, fs.resolvePath(root, rel), rel === "." ? "." : rel, true, budget, entries, new Set(archivePath ? [archivePath] : []), notes);
    }
    for (const entry of entries) log.push(entry.name);
    let data = buildTar(entries);
    if (useGzip) data = await gzip(data);
    const listing = verbose ? log.join("\n") + "\n" : "";
    const stderr = [...new Set(notes)].map((n) => `tar: ${n}\n`).join("");
    if (!archivePath) return binaryResult(data, stderr + listing);
    await fs.writeFile(archivePath, data);
    return ok(listing, stderr);
  }

  let data = archivePath ? await fs.readFileBuffer(archivePath) : fromLatin1(String(ctx.stdin ?? ""));
  if (isGzip(data)) data = await gunzip(data);
  else if (useGzip && data.length) throw new ArchiveError("not in gzip format");
  const wanted = paths.map((p) => p.replace(/^(\.\/)+/, "").replace(/\/+$/, ""));
  const members = parseTar(data, new Budget()).filter((m) => {
    if (!wanted.length) return true;
    const name = m.name.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
    return wanted.some((w) => name === w || name.startsWith(`${w}/`));
  });
  if (mode === "t") {
    const lines = members.map((m) => (verbose ? `${m.dir ? "d" : "-"}${(m.mode & 0o777).toString(8).padStart(4, "0")} ${String(m.data.length).padStart(8)} ${m.name}` : m.name));
    return ok(lines.length ? `${lines.join("\n")}\n` : "");
  }
  for (const m of members) safeRelativePath(m.name); // validate everything before writing anything
  for (const m of members) {
    if (await writeExtracted(fs, root, m.name, m.dir, m.data)) log.push(m.name);
  }
  return ok(verbose && log.length ? `${log.join("\n")}\n` : "");
}

export function createTarCommand(defineCommand: DefineCommand): Command {
  return defineCommand("tar", async (args, ctx) => {
    try { return await runTar(args, ctx); } catch (error) { return failure("tar", error); }
  });
}

// ───────────────────────────── zip / unzip ─────────────────────────────

async function runZip(args: string[], ctx: CommandContext): Promise<ExecResult> {
  let recursive = false, quiet = false, junk = false;
  let level: 0 | 6 = 6;
  const operands: string[] = [];
  for (const arg of args) {
    if (/^-[rqj0-9]+$/.test(arg)) {
      for (const flag of arg.slice(1)) {
        if (flag === "r") recursive = true; else if (flag === "q") quiet = true; else if (flag === "j") junk = true; else if (flag === "0") level = 0;
      }
    } else operands.push(arg);
  }
  const [out, ...inputs] = operands;
  if (!out || inputs.length === 0) throw new ArchiveError("Usage: zip [-r] [-q] [-j] [-0] ARCHIVE.zip FILE...");
  const { fs } = ctx;
  const outPath = fs.resolvePath(ctx.cwd, /\.[^./]+$/.test(out) ? out : `${out}.zip`);
  const entries: Entry[] = [];
  const budget = new Budget();
  const notes: string[] = [];
  for (const raw of inputs) {
    const rel = raw.replace(/^\/+/, "").replace(/^(\.\/)+/, "");
    await collect(fs, fs.resolvePath(ctx.cwd, raw), rel || ".", recursive, budget, entries, new Set([outPath]), notes);
  }
  const files: Zippable = {};
  const lines: string[] = [];
  for (const entry of entries) {
    const name = junk ? entry.name.replace(/\/+$/, "").split("/").pop()! + (entry.dir ? "/" : "") : entry.name;
    if (junk && entry.dir) continue;
    files[name] = [entry.data, { level: entry.dir ? 0 : level, mtime: new Date(Math.max(entry.mtime, 315532800) * 1000) }];
    lines.push(`  adding: ${name}${entry.dir ? "" : level === 0 ? " (stored 0%)" : " (deflated)"}`);
  }
  await fs.writeFile(outPath, zipSync(files));
  return ok(quiet ? "" : `${lines.join("\n")}\n`, notes.map((n) => `zip warning: ${n}\n`).join(""));
}

async function runUnzip(args: string[], ctx: CommandContext): Promise<ExecResult> {
  let list = false, listNames = false, overwrite = false, quiet = false, dir: string | undefined;
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "-d") { dir = args[++i]; if (dir === undefined) throw new ArchiveError("option -d requires a directory"); }
    else if (arg.startsWith("-d") && arg.length > 2) dir = arg.slice(2);
    else if (arg === "-Z1") listNames = true;
    else if (/^-[loqn]+$/.test(arg)) {
      for (const flag of arg.slice(1)) { if (flag === "l") list = true; else if (flag === "o") overwrite = true; else if (flag === "q") quiet = true; }
    } else operands.push(arg);
  }
  const [archive, ...patterns] = operands;
  if (!archive) throw new ArchiveError("Usage: unzip [-l|-Z1] [-o] [-q] [-d DIR] ARCHIVE.zip [FILE...]");
  const { fs } = ctx;
  const archivePath = fs.resolvePath(ctx.cwd, archive);
  const data = await fs.readFileBuffer(archivePath);
  const budget = new Budget();
  const matches = (name: string) => patterns.length === 0 || patterns.some((p) => name === p || name.startsWith(`${p.replace(/\/+$/, "")}/`));
  const names: Array<{ name: string; size: number }> = [];
  const inflated = unzipSync(data, {
    filter: (file) => {
      if (!matches(file.name)) return false;
      budget.add(file.originalSize); // checked from central directory before inflating
      safeRelativePath(file.name);
      names.push({ name: file.name, size: file.originalSize });
      return !list && !listNames;
    },
  });
  if (listNames) return ok(names.map((n) => n.name).join("\n") + (names.length ? "\n" : ""));
  if (list) {
    const rows = names.map((n) => `${String(n.size).padStart(9)}  ${n.name}`);
    const total = names.reduce((sum, n) => sum + n.size, 0);
    return ok([`Archive:  ${archive}`, "  Length  Name", "---------  ----", ...rows, "---------  ----", `${String(total).padStart(9)}  ${names.length} file${names.length === 1 ? "" : "s"}`].join("\n") + "\n");
  }
  const root = dir ? fs.resolvePath(ctx.cwd, dir) : ctx.cwd;
  const lines: string[] = [`Archive:  ${archive}`];
  let skipped = "";
  for (const { name } of names) {
    const isDir = name.endsWith("/");
    if (await writeExtracted(fs, root, name, isDir, inflated[name] ?? new Uint8Array(0), overwrite)) lines.push(`${isDir ? "   creating" : "  inflating"}: ${name}`);
    else if (!isDir) skipped += `unzip: not replacing existing file '${name}' (use -o)\n`;
  }
  return ok(quiet ? "" : `${lines.join("\n")}\n`, skipped);
}

export function createZipCommand(defineCommand: DefineCommand): Command {
  return defineCommand("zip", async (args, ctx) => {
    try { return await runZip(args, ctx); } catch (error) { return failure("zip", error); }
  });
}
export function createUnzipCommand(defineCommand: DefineCommand): Command {
  return defineCommand("unzip", async (args, ctx) => {
    try { return await runUnzip(args, ctx); } catch (error) { return failure("unzip", error); }
  });
}
