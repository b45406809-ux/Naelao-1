import { describe, expect, it } from "vitest";
import { AGENT_SKILL_BODY_MAX_BYTES, AGENT_SKILL_DESCRIPTION_MAX_CHARACTERS, parseAgentSkillMarkdown, toAgentSkillMarkdown } from "./agent-skill-md.js";

const doc = (frontmatter: string, body = "# Steps\n\nDo the thing.\n") => `---\n${frontmatter}\n---\n${body}`;

describe("Agent Skills SKILL.md import (D17 S1.g, T0 frontmatter)", () => {
  it("accepts name and description and keeps the body unchanged", () => {
    const result = parseAgentSkillMarkdown(doc("name: triage-ticket\ndescription: \"Sort and route support tickets.\"\nlicense: MIT"));
    expect(result).toEqual({ ok: true, skill: { name: "triage-ticket", description: "Sort and route support tickets.",
      body: "# Steps\n\nDo the thing.\n", extra: { license: "MIT" } } });
  });

  it("refuses a missing name", () => {
    expect(parseAgentSkillMarkdown(doc("description: no name here"))).toEqual({ ok: false, error: "name_missing" });
  });

  it("refuses a path-like or whitespace name", () => {
    expect(parseAgentSkillMarkdown(doc("name: ../x\ndescription: d"))).toEqual({ ok: false, error: "name_invalid" });
    expect(parseAgentSkillMarkdown(doc("name: has space\ndescription: d"))).toEqual({ ok: false, error: "name_invalid" });
  });

  it("refuses a description over the limit and accepts one at exactly the limit", () => {
    const atLimit = "d".repeat(AGENT_SKILL_DESCRIPTION_MAX_CHARACTERS);
    expect(parseAgentSkillMarkdown(doc(`name: a\ndescription: ${atLimit}`)).ok).toBe(true);
    expect(parseAgentSkillMarkdown(doc(`name: a\ndescription: ${atLimit}d`))).toEqual({ ok: false, error: "description_too_long" });
  });

  it("refuses a missing or blank description", () => {
    expect(parseAgentSkillMarkdown(doc("name: a"))).toEqual({ ok: false, error: "description_missing" });
    expect(parseAgentSkillMarkdown(doc("name: a\ndescription:   "))).toEqual({ ok: false, error: "description_missing" });
  });

  it("refuses text without frontmatter, an unterminated block and a non key-value line", () => {
    expect(parseAgentSkillMarkdown("# just markdown")).toEqual({ ok: false, error: "frontmatter_missing" });
    expect(parseAgentSkillMarkdown("---\nname: a\ndescription: d\n")).toEqual({ ok: false, error: "frontmatter_unterminated" });
    expect(parseAgentSkillMarkdown(doc("name: a\ndescription: d\nnot a key value"))).toEqual({ ok: false, error: "frontmatter_line_invalid" });
  });

  it("refuses a body over the size cap", () => {
    const big = "x".repeat(AGENT_SKILL_BODY_MAX_BYTES + 1);
    expect(parseAgentSkillMarkdown(doc("name: a\ndescription: d", big))).toEqual({ ok: false, error: "body_too_large" });
  });

  it("accepts CRLF line endings", () => {
    expect(parseAgentSkillMarkdown("---\r\nname: a\r\ndescription: d\r\n---\r\nbody\r\n").ok).toBe(true);
  });
});

describe("SKILL.md export", () => {
  it("reads back what it wrote, with a multi-line description on one line", () => {
    const text = toAgentSkillMarkdown({ name: "weekly-report", description: "Write the\nweekly report", body: "# Steps\n1. Read sales" });
    expect(parseAgentSkillMarkdown(text)).toEqual({ ok: true, skill: { name: "weekly-report", description: "Write the weekly report", body: "# Steps\n1. Read sales", extra: {} } });
  });
});
