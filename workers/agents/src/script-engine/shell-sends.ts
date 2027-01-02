// What an approved shell script may send (owner, 2026-12-31). The person is shown the script, so one approval
// covers exactly the sends written out in it: each one, once. A value worked out while the script runs, or a
// loop, was never shown, and that send has to be asked for on its own.
import { astCommands } from "./shell-ast-words.js";
import { interceptPlatformCli } from "./virtual-cli.js";

/** Send by a saved draft's id, so a script never shows who it goes to or what it says. */
const DRAFT_SENDS = new Set(["mail.send", "phone.send"]);
const SEND_OPERATIONS = new Set([...DRAFT_SENDS, "agentmail.send", "agentmail.reply", "agentmail.reply_all"]);
const SENDING_TOOL = /(?:^|_)(?:SEND|SENDS|REPLY|FORWARD|CALL|DIAL|SMS)(?:_|$)/i;
/** Web lookups carry their words out to a public site. */
const WEB_LOOKUPS = /^(?:web-search[.:])?(?:search|fetch_page|extract_content|download_file)$/;

/** An email, text or phone call leaving Naelao, whichever way the shell is asked to make it. */
export function isSend(words: readonly string[], operation: string | undefined, params: Record<string, unknown>): boolean {
  if (operation) {
    return SEND_OPERATIONS.has(operation) || operation === "mcp.call" && SENDING_TOOL.test(String(params.tool ?? ""));
  }
  if (words[0] === "resend" || words[0] === "twilio") return !words.some((word) => word === "list" || word === "get" || word === "retrieve");
  return words[0] === "api" && !/^(?:GET|HEAD)$/i.test(words[2] ?? "");
}

export const isWebLookup = (operation: string): boolean => WEB_LOOKUPS.test(operation);

/** The commands written out in full in a script, each usable once. */
export function writtenCommands(script: string): {
  listed(words: readonly string[], operation?: string): boolean;
  take(words: readonly string[], operation?: string): boolean;
} {
  const left = new Map<string, number>();
  for (const { name, args } of astCommands(script) ?? []) {
    if (name === undefined || args.includes(undefined)) continue;
    const key = JSON.stringify([name, ...args]);
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  // A draft send that is the whole command was asked about as itself, with who it goes to and what it says.
  let alone: string | undefined;
  try { alone = interceptPlatformCli(script)?.operation; } catch { /* Not one command. */ }
  return {
    listed(words: readonly string[], operation?: string) {
      if (operation && DRAFT_SENDS.has(operation) && alone !== operation) return false;
      return left.has(JSON.stringify(words));
    },
    take(words, operation) {
      if (operation && DRAFT_SENDS.has(operation) && alone !== operation) return false;
      const key = JSON.stringify(words);
      const count = left.get(key) ?? 0;
      if (count) left.set(key, count - 1);
      return count > 0;
    },
  };
}
