// Judges a shell script by what it does, so that reading does not ask however it is worded (owner, 2026-12-31).
// This only picks what may be tried unasked. code-exec holds such a script to reading where each call is made:
// no other platform command, no network, no container. So a word built at run time cannot turn into a change.
import { APP_LISTINGS, APP_READ_ACTION, namesAnEffect } from "./app-reads.js";
import { isReadSafeOperation, UNASKED_READS } from "./assistant-access.js";
import { PLATFORM_COMMAND_NAMES } from "./just-bash-shell.js";
import { astCommands, type ShellCommand } from "./shell-ast-words.js";
import { interceptPlatformWords } from "./virtual-cli.js";

/** An operation that only looks something up. `mcp.call` is judged by the tool it names, not here. */
export function isLookup(operation: string): boolean {
  const name = operation.replace(/^web-search[.:](?=(?:search|fetch_page|extract_content)$)/, "");
  return name !== APP_READ_ACTION && (APP_LISTINGS.includes(name) || isReadSafeOperation(name) || UNASKED_READS.includes(name)
    || /^skill\.(?:list|read|search)$/.test(name));
}

/** Runs text the script does not show. */
const UNJUDGEABLE = new Set(["sh", "bash", "zsh", "dash", "eval", "source", ".", "alias", "trap", "exec", "busybox", "perl", "ruby", "php", "lua"]);
/** Deletes or moves files, or wants the network or a program that the held shell does not have. */
const NOT_A_READ = new Set(["rm", "rmdir", "mv", "truncate", "shred", "dd",
  "curl", "wget", "fetch-md", "git", "npm", "npx", "pnpm", "yarn", "pip", "pip3", "sqlite3"]);
/** Their arguments can name a further command. */
const RUNS_ARGUMENTS = new Set(["xargs", "env", "timeout", "nohup", "nice", "time", "command", "builtin", "sudo", "stdbuf", "watch", "coproc", "doas", "find", "awk", "gawk", "mawk", "sed"]);

/**
 * True when every command in the script only reads or works inside the sandbox. A script that sends, changes or
 * deletes anything, mixes that with reading, or cannot be judged is false, and so asks.
 * `mayRun` is false for an operation the person asked to approve.
 */
export function shellOnlyReads(command: string, shellOperationNames: ReadonlySet<string> | undefined, mayRun: (operation: string) => boolean): boolean {
  const commands = astCommands(command);
  if (!commands) return false;
  // A tool written out as a send or a change asks.
  if ([...command.matchAll(/["']tool\\*["']\s*:\s*\\*["']([A-Za-z0-9_.-]+)/g)].some((match) => namesAnEffect(match[1]!))) return false;
  const platform = (name: string) => PLATFORM_COMMAND_NAMES.includes(name) || /^(?:ext|auto):/.test(name) || shellOperationNames?.has(name) === true;
  return commands.every(({ name, args }: ShellCommand) => {
    if (name === undefined || UNJUDGEABLE.has(name) || NOT_A_READ.has(name)) return false;
    if (RUNS_ARGUMENTS.has(name)) {
      return args.every((arg) => arg !== undefined && !/\bsystem\s*\(/.test(arg)
        && !arg.split(/[^A-Za-z0-9_.:-]+/).some((word) => platform(word) || UNJUDGEABLE.has(word) && word !== "." || NOT_A_READ.has(word)));
    }
    if (!platform(name)) return true;
    const operation = platformOperation(name, args, shellOperationNames);
    if (operation === null) return true;
    return operation !== undefined && mayRun(operation) && (operation === "mcp.call" || isLookup(operation));
  });
}

/** The operation a platform command runs; null when it can only print help or its usage; undefined when unknown. */
function platformOperation(name: string, args: Array<string | undefined>, shellOperationNames?: ReadonlySet<string>): string | null | undefined {
  const registered = shellOperationNames?.has(name) === true;
  if (registered && args.includes("--help")) return null;
  // The operation is named by these words, so they must be written out.
  if (!PLATFORM_COMMAND_NAMES.includes(name)) return registered ? name : undefined;
  if (args.length && args[0] === undefined) return undefined;
  if (name === "naelao" || name === "avos") {
    if (args.length > 1 && args[1] === undefined) return undefined;
    if (args[0] === "op" && args[1] && !args[1].startsWith("-")) return args[1];
  }
  try {
    const dispatch = interceptPlatformWords([name, ...args.map((arg) => arg ?? "x")]);
    return dispatch ? dispatch.operation : registered ? name : undefined;
  } catch (error) {
    return error instanceof Error && error.message.startsWith("usage:") ? null : undefined;
  }
}
