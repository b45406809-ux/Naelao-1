/** The command text outside single- and double-quoted strings (quoted content blanked). A double-
 *  quoted string still counts `$(` and backticks, since the shell would expand those. */
export function unquotedShellText(command: string): string {
  let out = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "\\") { i++; out += "  "; continue; }
    if (c === "'") { const end = command.indexOf("'", i + 1); if (end < 0) return out + command.slice(i); out += " ".repeat(end - i + 1); i = end; continue; }
    if (c === '"') {
      let j = i + 1, inner = "";
      for (; j < command.length && command[j] !== '"'; j++) { if (command[j] === "\\") { j++; inner += "  "; continue; } inner += command[j]; }
      out += " " + inner.replace(/[^`$(]/g, " ") + " ";
      i = j; continue;
    }
    out += c;
  }
  return out;
}
