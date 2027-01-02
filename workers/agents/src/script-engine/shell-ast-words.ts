// D14-11: command names taken from just-bash's own parse tree, the parser that executes the script. The gate takes
// the union of these and its text scan, so a difference between the two parsers can only add a question.
import { Bash } from "just-bash/browser";

let parser: Bash | undefined;
type Node = Record<string, unknown>;

/** The literal text of a command name, or undefined when it is only known at run time. */
function literal(parts: unknown): string | undefined {
  let text = "";
  for (const part of parts as Node[]) {
    if (part.type === "Literal" || part.type === "SingleQuoted" || part.type === "Escaped") text += String(part.value);
    else if (part.type === "DoubleQuoted") {
      const inner = literal(part.parts);
      if (inner === undefined) return undefined;
      text += inner;
    } else return undefined;
  }
  return text;
}

export interface ShellCommand { name: string | undefined; args: Array<string | undefined> }

/** Every command in the script with its words; a word only known at run time is undefined. */
export function astCommands(source: string): ShellCommand[] | undefined {
  let tree: unknown;
  try {
    parser ??= new Bash();
    tree = parser.transform(source).ast;
  } catch { return undefined; }
  const commands: ShellCommand[] = [];
  const pending: unknown[] = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object") continue;
    const record = node as Node;
    if (record.type === "SimpleCommand" && record.name) {
      commands.push({
        name: literal((record.name as Node).parts)?.split("/").at(-1),
        args: ((record.args ?? []) as Node[]).map((arg) => literal(arg.parts)),
      });
    }
    pending.push(...Object.values(record));
  }
  return commands;
}

/**
 * Every command name in the script, however deeply nested (substitutions, functions, heredocs, conditions).
 * `dynamic` when a name is computed at run time; undefined when the parser cannot read the script.
 */
export function astCommandWords(source: string): { words: string[]; dynamic: boolean } | undefined {
  let tree: unknown;
  try {
    parser ??= new Bash();
    tree = parser.transform(source).ast;
  } catch { return undefined; }
  const words: string[] = [];
  let dynamic = false;
  const pending: unknown[] = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object") continue;
    const record = node as Node;
    if (record.type === "SimpleCommand" && record.name) {
      const name = literal((record.name as Node).parts);
      if (name === undefined) dynamic = true;
      else words.push(name.split("/").at(-1)!);
    }
    pending.push(...Object.values(record));
  }
  return { words, dynamic };
}
