import { describe, expect, it } from "vitest";
import { projectFactRelevance } from "./project-fact-relevance.js";

// D05.8.9: hand-labelled questions against a small business's facts. `dev` was used to choose the
// filler words; `test` was written before the change and only measured.
const FACTS = [
  "refund window is 30 days",
  "opening hours are 9am to 5pm weekdays",
  "delivery van colour teal",
  "accountant is named Dana Levi",
  "supplier for coffee beans is Northpeak Roasters",
  "launch budget is 4000 dollars",
  "shipping to Ireland costs 12 euros",
  "wifi password policy rotate monthly",
  "team lunch happens on Fridays",
  "logo colour is navy blue",
];
type Case = [question: string, fact: number | null];
const DEV: Case[] = [
  ["refund window", 0], ["can you tell me the refund window please", 0], ["what are your opening hours", 1],
  ["do you know our opening hours today", 1], ["delivery van colour", 2], ["who is my accountant", 3],
  ["could you remind me about the launch budget", 5], ["how much does shipping to Ireland cost", 6],
  ["please draft a poem about the sea", null], ["can you tell me a joke", null], ["what is the weather today", null],
  ["remind me to call the bank", null], ["how do I reset my password", null], ["what colour is the sky", null],
];
const TEST: Case[] = [
  ["tell me the refund window", 0], ["could you please check our opening hours", 1], ["what colour is the delivery van", 2],
  ["do we have a supplier for coffee beans", 4], ["what was the launch budget again", 5], ["can you remind me when team lunch happens", 8],
  ["what is our logo colour", 9], ["how much is shipping to Ireland", 6],
  ["write an email to a customer about their order", null], ["what time is it in Tokyo", null], ["can you summarise this document", null],
  ["how much does a coffee cost in Paris", null], ["help me plan a holiday", null], ["is the shop dog friendly", null],
];

function measure(cases: Case[], threshold = 0.8) {
  let truePositive = 0, falsePositive = 0, positives = 0;
  for (const [question, expected] of cases) {
    if (expected !== null) positives += 1;
    FACTS.forEach((fact, index) => {
      if (projectFactRelevance(question, fact) < threshold) return;
      if (index === expected) truePositive += 1; else falsePositive += 1;
    });
  }
  return { precision: truePositive / Math.max(1, truePositive + falsePositive), recall: truePositive / positives };
}

describe("memory relevance bench", () => {
  it("stays precise while finding facts asked for in ordinary sentences", () => {
    for (const threshold of [0.5, 0.67, 0.8, 1]) console.log(threshold, "dev", measure(DEV, threshold), "test", measure(TEST, threshold));
    expect(measure(TEST).precision).toBeGreaterThanOrEqual(0.9);
    expect(measure(TEST).recall).toBeGreaterThanOrEqual(0.9);
  });
});
