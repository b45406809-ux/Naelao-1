/**
 * `yq` for the just-bash shell (mikefarah-style CLI). Input is converted to JSON, the expression runs through
 * just-bash's built-in `jq` (via `ctx.exec`), and the result is rendered as yaml/json/toml.
 */
import type { Command, CommandContext, ExecResult } from "just-bash/browser";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { parseAllDocuments, stringify as stringifyYaml } from "yaml";

type DefineCommand = typeof import("just-bash/browser").defineCommand;
type Format = "yaml" | "json" | "toml";

const USAGE = "Usage: yq [-p yaml|json|toml] [-o yaml|json|toml] [-r] [-i] [-n] [-j] EXPRESSION [FILE...]";
const FORMATS: readonly string[] = ["yaml", "yml", "json", "toml"];
const MAX_INPUT_BYTES = 8 * 1024 * 1024;

const fail = (stderr: string, exitCode = 1): ExecResult => ({ stdout: "", stderr: `yq: ${stderr}\n`, exitCode });
const normalize = (value: string): Format | null => {
  const v = value.toLowerCase();
  if (!FORMATS.includes(v)) return null;
  return v === "yml" ? "yaml" : (v as Format);
};
const fromExtension = (path: string): Format | null => normalize(path.slice(path.lastIndexOf(".") + 1));
/** `ctx.stdin` is a latin1-shaped byte string; decode it as UTF-8. */
const fromBytes = (value: string) => new TextDecoder().decode(Uint8Array.from(value, (c) => c.charCodeAt(0) & 0xff));

function parseInput(text: string, format: Format): unknown[] {
  if (format === "json") return [JSON.parse(text)];
  if (format === "toml") return [parseToml(text)];
  const docs = parseAllDocuments(text);
  for (const doc of docs) if (doc.errors.length) throw new Error(doc.errors[0]!.message);
  return docs.map((doc) => doc.toJS() ?? null);
}

function render(values: unknown[], format: Format, raw: boolean): string {
  const end = values.length ? "\n" : "";
  if (format === "json") return values.map((v) => (raw && typeof v === "string" ? v : JSON.stringify(v, null, 2))).join("\n") + end;
  if (format === "toml") {
    return values.map((v) => {
      if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("only a map can be encoded as toml");
      return stringifyToml(v as Record<string, unknown>);
    }).join("\n") + end;
  }
  return values.map((v) => (raw && typeof v === "string" ? `${v}\n` : stringifyYaml(v === undefined ? null : v))).join("---\n");
}

export function createYqCommand(defineCommand: DefineCommand): Command {
  return defineCommand("yq", async (args: string[], ctx: CommandContext): Promise<ExecResult> => {
    let input: Format | null = null;
    let output: Format = "yaml";
    let raw = false, inPlace = false, nullInput = false;
    const positional: string[] = [];
    let flagsDone = false;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      if (flagsDone || arg === "-" || !arg.startsWith("-")) { positional.push(arg); continue; }
      if (arg === "--") { flagsDone = true; continue; }
      if (arg === "--help" || arg === "-h") return { stdout: `${USAGE}\n`, stderr: "", exitCode: 0 };
      const long = arg.match(/^--(input-format|output-format)(?:=(.*))?$/);
      if (long || arg === "-p" || arg === "-o") {
        const isInput = long ? long[1] === "input-format" : arg === "-p";
        const value = long?.[2] ?? args[++i];
        const format = value === undefined ? null : normalize(value);
        if (!format) return fail(`unsupported ${isInput ? "input" : "output"} format '${value ?? ""}' (yaml, json, toml)`);
        if (isInput) input = format; else output = format;
      } else if (arg.startsWith("-p") || arg.startsWith("-o")) {
        const format = normalize(arg.slice(2));
        if (!format) return fail(`unsupported format '${arg.slice(2)}'`);
        if (arg[1] === "p") input = format; else output = format;
      } else if (arg === "-j" || arg === "--tojson") output = "json";
      else if (arg === "--inplace") inPlace = true;
      else if (arg === "--raw-output") raw = true;
      else if (arg === "--null-input") nullInput = true;
      else if (/^-[irnPe]+$/.test(arg)) {
        for (const flag of arg.slice(1)) {
          if (flag === "i") inPlace = true; else if (flag === "r") raw = true; else if (flag === "n") nullInput = true;
        }
      } else return fail(`unknown option ${arg}\n${USAGE}`, 2);
    }
    const expression = positional.shift() ?? ".";
    const files = positional;
    if (!ctx.exec) return fail("sub-command execution is unavailable in this context");
    if (inPlace && (files.length === 0 || files.includes("-"))) return fail("--inplace needs file arguments");

    const runJq = async (value: unknown): Promise<unknown[]> => {
      const result = await ctx.exec!("jq", { cwd: ctx.cwd, stdin: JSON.stringify(value ?? null), args: ["-c", expression] });
      if (result.exitCode !== 0) throw new Error(result.stderr.replace(/^jq: /, "").trim() || "expression failed");
      return result.stdout.split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line));
    };
    const evaluate = async (text: string, format: Format): Promise<string> => {
      const docs = nullInput ? [null] : parseInput(text, format);
      const results: unknown[] = [];
      for (const doc of docs) results.push(...(await runJq(doc)));
      return render(results, output, raw);
    };

    let stdout = "";
    try {
      if (nullInput && files.length === 0) return { stdout: await evaluate("", "yaml"), stderr: "", exitCode: 0 };
      for (const file of files.length ? files : ["-"]) {
        let text: string;
        if (file === "-") text = fromBytes(String(ctx.stdin ?? ""));
        else {
          const bytes = await ctx.fs.readFileBuffer(ctx.fs.resolvePath(ctx.cwd, file));
          if (bytes.byteLength > MAX_INPUT_BYTES) return fail(`${file}: file too large`);
          text = new TextDecoder().decode(bytes);
        }
        const format = input ?? (file === "-" ? null : fromExtension(file)) ?? "yaml";
        const rendered = await evaluate(text, format);
        if (inPlace) await ctx.fs.writeFile(ctx.fs.resolvePath(ctx.cwd, file), rendered);
        else stdout += rendered;
      }
    } catch (error) {
      return { stdout, stderr: `yq: ${error instanceof Error ? error.message : String(error)}\n`, exitCode: 1 };
    }
    return { stdout, stderr: "", exitCode: 0 };
  });
}
