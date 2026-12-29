// What a file is, and how its content is read for a preview. No React here.

export type FileKind = "doc" | "sheet" | "page" | "image" | "other";
export type FileFilter = "all" | Exclude<FileKind, "other">;
const KINDS: Record<Exclude<FileKind, "other">, readonly string[]> = {
  doc: ["md", "txt", "doc", "docx", "pdf", "rtf", "odt"],
  sheet: ["csv", "tsv", "xls", "xlsx", "ods"],
  page: ["html", "htm"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"],
};
export const extension = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
export const fileName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
export function fileKind(path: string): FileKind {
  const end = extension(path);
  return (Object.keys(KINDS) as Array<keyof typeof KINDS>).find((kind) => KINDS[kind].includes(end)) ?? "other";
}
export function fileSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Folders and files directly inside `folder` ("" is the top). */
export function inFolder<T extends { path: string }>(files: readonly T[], folder: string): { folders: string[]; files: T[] } {
  const start = folder ? `${folder}/` : "";
  const folders = new Set<string>(), here: T[] = [];
  for (const file of files) {
    const path = file.path.replace(/^\/+/, "");
    if (!path.startsWith(start)) continue;
    const rest = path.slice(start.length), cut = rest.indexOf("/");
    if (cut < 0) here.push(file); else folders.add(rest.slice(0, cut));
  }
  return { folders: [...folders].sort((a, b) => a.localeCompare(b)), files: here };
}

const MAX_ROWS = 501, MAX_COLUMNS = 100;
/** Reads quoted fields, and stops at what a preview can show. */
export function parseTable(text: string, separator: "," | "\t" = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const endField = () => { if (row.length < MAX_COLUMNS) row.push(field); field = ""; };
  for (let i = 0; i < text.length && rows.length < MAX_ROWS; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === separator) endField();
    else if (c === "\n") { endField(); rows.push(row); row = []; }
    else if (c !== "\r") field += c;
  }
  if (rows.length < MAX_ROWS && (field || row.length)) { endField(); rows.push(row); }
  return rows;
}
export function columnName(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : columnName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + index % 26);
}

export interface Piece { kind: "same" | "new" | "old"; text: string }
/** Suggested changes are written `++added++` and `~~removed~~`. */
export function changePieces(text: string): Piece[] {
  return text.split(/(\+\+[\s\S]*?\+\+|~~[\s\S]*?~~)/g).filter(Boolean).map((part) =>
    /^\+\+[\s\S]*\+\+$/.test(part) && part.length > 4 ? { kind: "new", text: part.slice(2, -2) }
      : /^~~[\s\S]*~~$/.test(part) && part.length > 4 ? { kind: "old", text: part.slice(2, -2) } : { kind: "same", text: part });
}
export interface Clause { index: number; pieces: Piece[]; changed: boolean }
export function clauses(text: string): Clause[] {
  return text.split(/\n\s*\n/).filter((part) => part.trim()).map((part, index) => {
    const pieces = changePieces(part);
    return { index, pieces, changed: pieces.some((piece) => piece.kind !== "same") };
  });
}
/** Only added text marks a document as having suggestions: `~~` alone is ordinary Markdown. */
export const hasSuggestions = (path: string, text: string) => ["md", "txt"].includes(extension(path)) && /\+\+[^+\s][\s\S]*?\+\+/.test(text);

export function decisionMessage(path: string, decisions: Record<number, "accept" | "keep">): string {
  const list = (want: "accept" | "keep") => Object.entries(decisions).filter(([, choice]) => choice === want).map(([index]) => Number(index) + 1).join(", ");
  const accept = list("accept"), keep = list("keep");
  return [`In ${path}:`, accept && `accept the suggested changes in part ${accept}.`, keep && `Keep the old text in part ${keep}.`, "Then save the file without the change marks."].filter(Boolean).join(" ");
}
export function cellMessage(path: string, cells: Record<string, string>): string {
  return `In ${path}, set ${Object.entries(cells).map(([cell, value]) => `${cell} to "${value}"`).join(", ")}. Then save the file.`;
}
