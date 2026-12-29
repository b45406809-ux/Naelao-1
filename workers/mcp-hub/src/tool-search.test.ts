// D11.8.14 progressive disclosure: above a tool-count threshold the model sees a search tool, not the full
// catalogue. These tests pin the lexical index used by that search tool (no model call, no network).
import { describe, expect, it } from "vitest";
import { PROGRESSIVE_DISCLOSURE_THRESHOLD, buildToolIndex, disclosureForTools, searchTools, shouldDiscloseProgressively, type ToolSummary } from "./tool-search.js";

const tools: ToolSummary[] = [
  { name: "GMAIL_LIST_MESSAGES", description: "List messages in the Gmail inbox matching a query" },
  { name: "GMAIL_SEND_EMAIL", description: "Send an email from the connected Gmail account" },
  { name: "NOTION_CREATE_PAGE", description: "Create a page in a Notion workspace" },
  { name: "SLACK_POST_MESSAGE", description: "Post a message to a Slack channel" },
  { name: "HUBSPOT_CREATE_CONTACT", description: "Create a contact record in HubSpot CRM" },
];

describe("D11.8.14 progressive disclosure", () => {
  it("discloses the full catalogue up to the threshold and switches to search above it", () => {
    expect(shouldDiscloseProgressively(PROGRESSIVE_DISCLOSURE_THRESHOLD)).toBe(false);
    expect(shouldDiscloseProgressively(PROGRESSIVE_DISCLOSURE_THRESHOLD + 1)).toBe(true);
  });
});

describe("tool search index", () => {
  const index = buildToolIndex(tools);

  it("ranks the tool whose name and description match the request first", () => {
    const top = searchTools(index, "send an email from gmail", 3);
    expect(top[0]?.name).toBe("GMAIL_SEND_EMAIL");
    expect(top.length).toBeLessThanOrEqual(3);
  });

  it("matches on name tokens, case and punctuation insensitively", () => {
    expect(searchTools(index, "hubspot contact", 1)[0]?.name).toBe("HUBSPOT_CREATE_CONTACT");
    expect(searchTools(index, "NOTION!!", 1)[0]?.name).toBe("NOTION_CREATE_PAGE");
  });

  it("returns nothing for a query with no overlap, and never more than the limit", () => {
    expect(searchTools(index, "weather forecast", 5)).toEqual([]);
    expect(searchTools(index, "message", 1)).toHaveLength(1);
  });

  it("ignores empty queries and caps oversized ones", () => {
    expect(searchTools(index, "   ", 5)).toEqual([]);
    const huge = "gmail ".repeat(5000);
    expect(searchTools(index, huge, 2).length).toBeLessThanOrEqual(2);
  });
});

describe("D11.8.14 tool listing disclosure", () => {
  const big = Array.from({ length: PROGRESSIVE_DISCLOSURE_THRESHOLD + 1 }, (_, i) => ({ name: `FILLER_TOOL_${i}`, description: "unrelated utility" }));
  const catalogue: ToolSummary[] = [...big, ...tools];

  it("keeps the full listing at or below the threshold, even with a query", () => {
    const small = disclosureForTools(tools, "send an email");
    expect(small.disclosure).toBe("full");
    expect(small.tools).toHaveLength(tools.length);
  });

  it("keeps the full listing above the threshold when no query is sent, so existing callers are unchanged", () => {
    const listed = disclosureForTools(catalogue, undefined);
    expect(listed.disclosure).toBe("full");
    expect(listed.total).toBe(catalogue.length);
    expect(listed.tools).toHaveLength(catalogue.length);
  });

  it("returns only the best matches above the threshold when a query is sent", () => {
    const found = disclosureForTools(catalogue, "send an email from gmail");
    expect(found.disclosure).toBe("search");
    expect(found.total).toBe(catalogue.length);
    expect(found.tools[0]?.name).toBe("GMAIL_SEND_EMAIL");
    expect(found.tools.length).toBeLessThanOrEqual(10);
    expect(found.tools.every(tool => !tool.name.startsWith("FILLER_TOOL"))).toBe(true);
  });
});

describe("names of the tools left out", () => {
  it("lists every tool a search did not return in full", () => {
    const tools = Array.from({ length: 40 }, (_, i) => ({ name: `tool_${i}`, description: i === 3 ? "sends an invoice" : "other" }));
    const found = disclosureForTools(tools, "invoice");
    expect(found.tools.map((tool) => tool.name)).toEqual(["tool_3"]);
    expect(found.other_names).toHaveLength(39);
    expect(found.other_names).not.toContain("tool_3");
    expect(disclosureForTools(tools, "").other_names).toBeUndefined();
  });
});
