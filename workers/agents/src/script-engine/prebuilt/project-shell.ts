/** P24.09b, first rung of a Project's computer: a shell over the Project's own files. It runs on an in-memory
 *  copy with no network and no platform commands, and saves changes through the same checked write as any other
 *  save, so it can do no more to the files than the bot's preset already allows. */
import type { PrebuiltScript, PrebuiltOpContext } from "./index.js";
import { r2Workspace, readFileWithHash, saveFileBytes } from "./r2-workspace.js";

const MAX_FILES = 100;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 20_000;
const ROOT = "/project";

const clip = (text: string) => text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (cut)` : text;
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index]);

export const projectShell: PrebuiltScript = {
  name: "project-shell",
  description: "Run shell commands over this Project's files.",
  domain: "files",
  requires_tier: 1,
  paramHints: { "project.shell": "command (string): a shell command; the Project's files are in the working directory" },
  operations: {
    async "project.shell"(args, ctx: PrebuiltOpContext) {
      if (!ctx.env.projectShell) throw new Error("project_shell_only_in_a_project_chat");
      const command = args["command"];
      if (typeof command !== "string" || !command.trim() || command.length > 10_000) throw new Error("'command' (string) is required");
      const listed = await r2Workspace.operations["Glob"]!({}, ctx) as { files: string[] };
      const before = new Map<string, { bytes: Uint8Array; hash: string }>();
      const leftOut: string[] = [];
      let total = 0;
      for (const path of listed.files) {
        const file = before.size < MAX_FILES ? await readFileWithHash(ctx, path) : null;
        if (!file || file.bytes.byteLength > MAX_FILE_BYTES || total + file.bytes.byteLength > MAX_TOTAL_BYTES) { leftOut.push(path); continue; }
        total += file.bytes.byteLength;
        before.set(path, { bytes: file.bytes, hash: file.hash });
      }
      const { Bash, InMemoryFs } = await import("just-bash/browser");
      const fs = new InMemoryFs(Object.fromEntries([...before].map(([path, file]) => [`${ROOT}/${path}`, file.bytes.slice()])));
      await fs.mkdir(ROOT, { recursive: true });
      const ran = await new Bash({ fs, cwd: ROOT, env: { HOME: ROOT } }).exec(command, { signal: AbortSignal.timeout(10_000) });

      const saved: string[] = [], refused: string[] = [];
      for (const absolute of fs.getAllPaths()) {
        if (!absolute.startsWith(`${ROOT}/`) || !(await fs.lstat(absolute)).isFile) continue;
        const path = absolute.slice(ROOT.length + 1);
        const bytes = await fs.readFileBuffer(absolute);
        const old = before.get(path);
        if (old && same(old.bytes, bytes)) continue;
        // A bot that only reads here has no write rule at the storage layer, so it is refused here. A file that
        // was too large to load is never overwritten by a new one of the same name.
        if (!ctx.env.groupGuestFileAccess || leftOut.includes(path) || bytes.byteLength > MAX_FILE_BYTES || saved.length >= MAX_FILES) { refused.push(path); continue; }
        try { await saveFileBytes(ctx, path, bytes, old?.hash ?? null); saved.push(path); }
        catch { refused.push(path); }
      }
      const removed = [];
      for (const path of before.keys()) if (!await fs.exists(`${ROOT}/${path}`)) removed.push(path);
      return {
        exit_code: ran.exitCode, stdout: clip(ran.stdout), stderr: clip(ran.stderr),
        ...(saved.length ? { saved } : {}),
        ...(refused.length ? { not_saved: refused, warning: `NOT SAVED, so tell the user these changes were not kept: you may not write them in this Project.` } : {}),
        ...(removed.length ? { not_removed: removed, note: "This shell does not delete files." } : {}),
        ...(leftOut.length ? { not_loaded: leftOut.slice(0, 50) } : {}),
      };
    },
  },
};
