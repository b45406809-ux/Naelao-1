import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export function read(rel: string): string {
  // The trace wrapper around a queue binding (D19.8.4) does not change what is sent; the contract
  // tests anchor on the binding itself.
  return readFileSync(join(ROOT, rel), "utf8").replace(/\btracedQueue\(([\w.]+[!?]?)\)/g, "$1");
}

/** Recursively list non-test .ts/.tsx files under a repo-relative directory. */
export function sourceFiles(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".next" || name === "dist") continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(relative(ROOT, full));
    }
  };
  walk(join(ROOT, rel));
  return out;
}

/** Text of the first balanced `{ ... }` / `( ... )` group starting at or after `from`. */
export function balancedGroup(src: string, from: number, open: "{" | "(" = "{"): string {
  const close = open === "{" ? "}" : ")";
  const start = src.indexOf(open, from);
  if (start < 0) throw new Error(`no ${open} after offset ${from}`);
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === open) depth++;
    else if (src[i] === close && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced group");
}

/** Replace `${...}` interpolations (balanced) with `x`; drop the query string. Returns a concrete path. */
export function concretePath(literal: string): string {
  let out = "";
  for (let i = 0; i < literal.length; i++) {
    if (literal[i] === "$" && literal[i + 1] === "{") {
      let depth = 0;
      let j = i + 1;
      for (; j < literal.length; j++) {
        if (literal[j] === "{") depth++;
        else if (literal[j] === "}" && --depth === 0) break;
      }
      out += "x";
      i = j;
    } else out += literal[i];
  }
  return out.split("?")[0] ?? out;
}

/**
 * Find the first-argument string/template literal of every call to one of `names` in `src`.
 * Skips calls whose first argument is not a literal (counted in `dynamic`).
 */
export function callPathLiterals(src: string, names: string[]): { literals: Array<{ literal: string; line: number }>; dynamic: number } {
  const literals: Array<{ literal: string; line: number }> = [];
  let dynamic = 0;
  const re = new RegExp(`\\b(?:${names.join("|")})\\b`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    if (src[i] === "<") {
      let depth = 0;
      for (; i < src.length; i++) {
        if (src[i] === "<") depth++;
        else if (src[i] === ">" && src[i - 1] !== "=" && --depth === 0) { i++; break; }
      }
    }
    if (src[i] !== "(") continue; // import / type reference, not a call
    if (/function\s+$/.test(src.slice(Math.max(0, m.index - 20), m.index))) continue; // declaration
    i++;
    while (/\s/.test(src[i] ?? "")) i++;
    const quote = src[i];
    if (quote !== "'" && quote !== '"' && quote !== "`") { dynamic++; continue; }
    let j = i + 1;
    let depth = 0;
    for (; j < src.length; j++) {
      const ch = src[j];
      if (ch === "\\") { j++; continue; }
      if (quote === "`" && ch === "$" && src[j + 1] === "{") { depth++; j++; continue; }
      if (quote === "`" && depth > 0 && ch === "}") { depth--; continue; }
      if (depth === 0 && ch === quote) break;
    }
    literals.push({ literal: src.slice(i + 1, j), line: src.slice(0, m.index).split("\n").length });
  }
  return { literals, dynamic };
}

/** Strip // line comments and block comments (good enough for object-literal key scans). */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

/** Top-level property names of the first balanced `{...}` after `from`. Handles `key: v`, shorthand and `...spread` (skipped). */
export function objectLiteralKeys(src: string, from: number): string[] {
  const body = balancedGroup(stripComments(src.slice(from)), 0, "{").slice(1, -1);
  const keys: string[] = [];
  let depth = 0;
  let current = "";
  const flush = () => {
    const m = /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\s*(?::|$)/.exec(current);
    if (m && !current.trim().startsWith("...")) keys.push((m[1] ?? m[2] ?? m[3]) as string);
    current = "";
  };
  for (const ch of body) {
    if ("{[(".includes(ch)) depth++;
    else if ("}])".includes(ch)) depth--;
    if (ch === "," && depth === 0) flush();
    else current += ch;
  }
  if (current.trim()) flush();
  return keys;
}

/** Property names declared in the first `{ a?: T; b: U }` type literal after `from`. */
export function typeLiteralKeys(src: string, from: number): string[] {
  const body = balancedGroup(stripComments(src.slice(from)), 0, "{").slice(1, -1);
  const keys: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of body) {
    if ("{[(<".includes(ch)) depth++;
    else if ("}])>".includes(ch)) depth--;
    if ((ch === ";" || ch === "\n") && depth === 0) {
      const m = /^\s*([A-Za-z_$][\w$]*)\??\s*:/.exec(current);
      if (m) keys.push(m[1] as string);
      current = "";
    } else current += ch;
  }
  const m = /^\s*([A-Za-z_$][\w$]*)\??\s*:/.exec(current);
  if (m) keys.push(m[1] as string);
  return keys;
}
