// Live check of the worker picker, a few Jev calls (well under one US cent). Runs only when asked for:
//   PICKER_LIVE=1 OPENROUTER_API_KEY=... vitest run src/script-engine/picker-compare.live
// (workflow model-compare.yml with models=picker). It prints what Jev picks next to a simple rule.
import { describe, expect, it } from "vitest";
import { SystemOneDecisionClient } from "@naelao/agent-sdk";
import { planWorkerPool } from "@naelao/billing-core";
import { fetchOpenRouterCatalog } from "../shared/openrouter-model-catalog.js";
import { selectWorkerModel } from "./worker-model-routing.js";

const TASKS: Array<[kind: "coding" | "general" | "toolUse", goal: string]> = [
  ["general", "Translate this one sentence into French: the shop opens at nine."],
  ["general", "Sort these 20 product names alphabetically."],
  ["general", "Summarise a 30-page supplier contract and list every date we must act by."],
  ["general", "Write a short friendly reply to a customer asking when their order ships."],
  ["coding", "Fix a race condition in a TypeScript job queue and add a test that fails without the fix."],
  ["coding", "Rename a CSS class across three files."],
  ["coding", "Design and write a database migration that splits a large table without downtime."],
  ["toolUse", "Search our inbox for unpaid invoices, then update the tracking sheet row by row."],
  ["toolUse", "Open the weather page and report today's temperature."],
  ["toolUse", "Book the cheapest of three meeting rooms after checking everyone's calendar."],
];

describe.runIf(process.env["PICKER_LIVE"] === "1")("worker picker, live", () => {
  it("compares Jev's choice with the best published score for the price", async () => {
    const key = process.env["OPENROUTER_API_KEY"]!;
    const pool = planWorkerPool("business");
    const cards = (await fetchOpenRouterCatalog(key)).filter((card) => pool.includes(card.model));
    const decision = new SystemOneDecisionClient({ apiKey: key, timeoutMs: 20_000 });
    const blend = (model: string) => { const card = cards.find((one) => one.model === model)!; return (3 * card.promptPriceUsdPerToken! + card.completionPriceUsdPerToken!) / 4 * 1e6; };
    const score = (model: string, kind: "coding" | "general" | "toolUse") => { const s = cards.find((one) => one.model === model)?.publishedScores; return s?.[kind] ?? s?.general; };
    const show = (model: string, kind: "coding" | "general" | "toolUse") => `${model.replace("openrouter/", "")} (score ${score(model, kind) ?? "unknown"}, $${blend(model).toFixed(3)}/M)`;
    for (const [kind, goal] of TASKS) {
      // The simple rule: the highest published score per dollar for this kind of task.
      const rule = [...cards].filter((card) => score(card.model, kind) !== undefined)
        .sort((a, b) => score(b.model, kind)! / blend(b.model) - score(a.model, kind)! / blend(a.model))[0]!.model;
      const picked = await selectWorkerModel({ plannerModel: "openrouter/vendor/planner", contextAffinity: "isolated", effort: "medium", goal,
        workerModelPool: { modelIds: pool, selectionMode: "automatic" }, workerModelCandidates: cards }, decision);
      console.log(`${kind} | ${goal}\n  Jev:  ${show(picked.model, kind)}\n  Rule: ${show(rule, kind)}\n  ${picked.reason}`);
      expect(pool).toContain(picked.model);
    }
  }, 300_000);
});
