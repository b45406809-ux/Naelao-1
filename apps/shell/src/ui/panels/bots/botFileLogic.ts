// Part 35: what an imported file will add, and what in it does nothing here. The server does not depend on these
// notices: a file never grants anything, whatever it says.

export type Notice = { id: "frontmatter" | "grants" | "files" } | { id: "settings"; names: string };

const GRANTS = /allowed[-_ ]?tools|auto[-_ ]?approv|(skip|without|no need (for|to)|never ask|don'?t ask)[^.\n]{0,30}(approv|permission|confirm)|requires_approval_for|bypass/i;
// `@path` includes, and folders a skill keeps next to SKILL.md.
const FILES = /(^|\s)@[\w./-]+\.\w{1,6}\b|\b(scripts|references|assets)\/[\w.-]+/m;
const FRONTMATTER = /^---\n([\s\S]*?)\n---(\n|$)/;

const common = (text: string): Notice[] => [
  ...(GRANTS.test(text) ? [{ id: "grants" as const }] : []),
  ...(FILES.test(text) ? [{ id: "files" as const }] : []),
];

/** An AGENTS.md or any notes file: the words come in, a settings block does not. */
export function analyzeImport(raw: string): { text: string; notices: Notice[] } {
  const normal = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const block = FRONTMATTER.exec(normal);
  const text = (block ? normal.slice(block[0].length) : normal).trim();
  return { text, notices: [...(block ? [{ id: "frontmatter" as const }] : []), ...common(normal)] };
}

/** A SKILL.md keeps its name and description; every other setting is ignored. */
export function analyzeSkill(raw: string): { text: string; notices: Notice[] } {
  const normal = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const names = [...(FRONTMATTER.exec(normal)?.[1] ?? "").matchAll(/^([A-Za-z][\w-]*):/gm)].map((match) => match[1]!).filter((name) => name !== "name" && name !== "description");
  return { text: normal.trim(), notices: [...(names.length ? [{ id: "settings" as const, names: names.join(", ") }] : []), ...common(normal)] };
}

export const joinBelow = (current: string, added: string) => current.trim() ? `${current.trimEnd()}\n\n${added}\n` : `${added}\n`;
