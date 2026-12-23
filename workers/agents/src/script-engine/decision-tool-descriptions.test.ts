import { describe, expect, it } from "vitest";
import { decisionTools } from "./reasoner";

// D06.8.13: each decision tool's description says when to use it and when not to, in one or two short sentences.
// The model chooses from these strings, so a bare two-word description leaves the choice to the tool name alone.
describe("decision tool descriptions say when to use each tool and when not to", () => {
  const tools = decisionTools(undefined, ["Bash", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "ui.render", "image.generate", "Discover", "AskUser"]);

  it("offers every decision tool with a description under 200 characters", () => {
    expect(tools.map((tool) => tool.name)).toEqual(["Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Picture", "Discover"]);
    for (const tool of tools) {
      expect(tool.description.length, tool.name).toBeLessThan(200);
    }
  });

  it("uses one or two sentences per description", () => {
    for (const tool of tools) {
      const sentences = tool.description.match(/[.!?](\s|$)/g) ?? [];
      expect(sentences.length, tool.name).toBeGreaterThanOrEqual(1);
      expect(sentences.length, tool.name).toBeLessThanOrEqual(2);
    }
  });

  it("gives each tool a 'not for' or 'do not' clause", () => {
    for (const tool of tools) {
      expect(tool.description, tool.name).toMatch(/\b(Not for|Do not|Never)\b/);
    }
  });

  it("pins the routing-critical contrasts the model must see", () => {
    const description = (name: string) => tools.find((tool) => tool.name === name)!.description;
    expect(description("Bash")).toContain("Do not use it to read or search files.");
    expect(description("Glob")).toContain("Not for searching inside files.");
    expect(description("Grep")).toContain("Not for finding files by name.");
    expect(description("Delegate")).toContain("Do not use it for a single lookup.");
    expect(description("AskUser")).toContain("Never ask in plain text, and never ask to confirm what they already asked for.");
    expect(description("Show")).toContain("Put a table, chart, diff or card on screen.");
  });
});
