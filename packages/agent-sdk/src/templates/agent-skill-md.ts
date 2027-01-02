// Parser for Agent Skills folders (SKILL.md with YAML-style frontmatter). Used by the assistant's skill import and
// export routes: `body` is stored as the manual and `description` as the catalogue line.
// Ruling: description limit 1,024 characters follows the Agent Skills spec as recorded in the master spec (unverified
// against agentskills.io from this container) — cost if wrong: an over-long but valid skill is refused; raise the constant.

export const AGENT_SKILL_NAME_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;
export const AGENT_SKILL_DESCRIPTION_MAX_CHARACTERS = 1_024;
export const AGENT_SKILL_BODY_MAX_BYTES = 512 * 1024;

export type AgentSkillParseError =
  | "frontmatter_missing"
  | "frontmatter_unterminated"
  | "frontmatter_line_invalid"
  | "name_missing"
  | "name_invalid"
  | "description_missing"
  | "description_too_long"
  | "body_too_large";

export interface ParsedAgentSkill {
  name: string;
  description: string;
  body: string;
  /** Other frontmatter keys, kept as strings for the importer to surface or ignore. */
  extra: Record<string, string>;
}

function unquote(raw: string): string {
  const value = raw.trim();
  const quoted = value.length >= 2 && (value[0] === "\"" || value[0] === "'") && value.at(-1) === value[0];
  return quoted ? value.slice(1, -1) : value;
}

export function parseAgentSkillMarkdown(text: string): { ok: true; skill: ParsedAgentSkill } | { ok: false; error: AgentSkillParseError } {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { ok: false, error: "frontmatter_missing" };
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return { ok: false, error: "frontmatter_unterminated" };
  const frontmatter = normalized.slice(4, end);
  const afterMarker = normalized.slice(end + 4);
  if (afterMarker.length > 0 && afterMarker[0] !== "\n") return { ok: false, error: "frontmatter_unterminated" };
  const body = afterMarker.replace(/^\n/, "");
  const values: Record<string, string> = {};
  let last = "";
  for (const line of frontmatter.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (match) {
      last = match[1]!;
      // `>` and `|` only say that the value follows on indented lines.
      values[last] = /^[>|][+-]?$/.test(match[2]!.trim()) ? "" : unquote(match[2] ?? "");
    } else if (last && /^(\s|-(\s|$))/.test(line)) {
      // Other tools write lists and long descriptions over several lines; keep them as one.
      values[last] = `${values[last]} ${line.trim()}`.trim();
    } else return { ok: false, error: "frontmatter_line_invalid" };
  }
  const { name, description, ...extra } = values;
  if (name === undefined || name === "") return { ok: false, error: "name_missing" };
  if (!AGENT_SKILL_NAME_PATTERN.test(name)) return { ok: false, error: "name_invalid" };
  if (description === undefined || description.trim() === "") return { ok: false, error: "description_missing" };
  if ([...description].length > AGENT_SKILL_DESCRIPTION_MAX_CHARACTERS) return { ok: false, error: "description_too_long" };
  if (new TextEncoder().encode(body).byteLength > AGENT_SKILL_BODY_MAX_BYTES) return { ok: false, error: "body_too_large" };
  return { ok: true, skill: { name, description, body, extra } };
}

/** A skill as a SKILL.md file that `parseAgentSkillMarkdown` reads back. */
export function toAgentSkillMarkdown(skill: { name: string; description: string; body: string }): string {
  const description = skill.description.replace(/\s+/g, " ").trim().slice(0, AGENT_SKILL_DESCRIPTION_MAX_CHARACTERS);
  return `---\nname: ${skill.name}\ndescription: ${description}\n---\n${skill.body}`;
}
