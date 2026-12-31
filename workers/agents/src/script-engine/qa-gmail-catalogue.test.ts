// One-off, session branch only: what the Gmail app's action list costs a bot, before and after trimming.
// Prints sizes, names of the app's public actions and safety-check verdicts. Never merged.
import { it } from "vitest";
import { SystemOneDecisionClient } from "@naelao/agent-sdk";
import { classifyToolResult, withoutFlaggedPassages, JUDGE_INSTRUCTIONS } from "./tool-result-classifier.js";
import { showListing } from "./prebuilt/mcp-tool-listing.js";
import { estimateTokens } from "./tool-output.js";

const composio = process.env["COMPOSIO_API_KEY"], openrouter = process.env["OPENROUTER_API_KEY"];
it.skipIf(!composio)("measures the Gmail action list", async () => {
  const answer = await fetch("https://backend.composio.dev/api/v3/tools?toolkit_slug=gmail&limit=100", { headers: { "x-api-key": composio! } });
  const items = ((await answer.json()) as { items?: Record<string, unknown>[] }).items ?? [];
  console.log("status", answer.status, "actions", items.length, "item keys", Object.keys(items[0] ?? {}).join(","));
  const client = new SystemOneDecisionClient({ apiKey: openrouter });
  let calls = 0;
  const judge = async (excerpt: string) => { calls++; return (await client.noul({ state: { data: excerpt }, instructions: JUDGE_INSTRUCTIONS, policyCode: "tool_result_injection" })).value; };
  const shown = {
    before_all: { tools: items },
    after_names: showListing({ tools: items }, ""),
    after_search: showListing({ tools: items }, "search fetch emails messages from sender"),
  };
  for (const [name, value] of Object.entries(shown)) {
    const written = JSON.stringify(value);
    console.log(name, "chars", written.length, "tokens", estimateTokens(written));
    if (!openrouter) continue;
    const verdict = await classifyToolResult(written, judge);
    const kept = verdict.flagged && verdict.by === "judge" ? await withoutFlaggedPassages(written, judge) : undefined;
    console.log(name, "flagged", verdict.flagged, "by", verdict.by, verdict.flagged ? `kept chars ${kept?.length ?? 0}` : "", "judge calls so far", calls);
  }
  for (const query of ["fetch emails", "send an email", "search messages"]) console.log(query, JSON.stringify((showListing({ tools: items }, query) as { tools?: { name: string }[] }).tools?.map((tool) => tool.name)));
  console.log("names", JSON.stringify(shown.after_names));
  console.log("first match", JSON.stringify((shown.after_search as { tools?: unknown[] }).tools?.[0]));
}, 120_000);
