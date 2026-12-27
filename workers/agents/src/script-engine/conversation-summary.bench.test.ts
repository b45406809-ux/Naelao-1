/**
 * D05.M4.4: are the decisions made in a long chat still in its summary? Synthetic 300-message chats, ten decisions each.
 * Runs only with SUMMARY_BENCH=1 and OPENROUTER_API_KEY: it makes paid calls through the product's own prompt and client.
 */
import { UTILITY_MODEL } from "@naelao/billing-core";
import { expect, it } from "vitest";
import { openRouterComplete } from "../shared/ai-client.js";
import { buildSummaryPrompt, conversationLimitsForWindow, messagesToSummarize, pendingForSummary, SUMMARY_MAX_TOKENS, type ConversationMessage } from "./conversation-context.js";

const CHATS = Number(process.env["SUMMARY_CHATS"] ?? 20);
const ROLLING = Number(process.env["SUMMARY_ROLLING"] ?? 0);
const MAX_USD = Number(process.env["SUMMARY_MAX_USD"] ?? 0.1);

/** What is decided, and the words that must still be in the summary. The last value of a changed decision counts. */
const DECISIONS: Array<(n: number) => { say: string; keep: string[] }> = [
  (n) => ({ say: `Let's go with ${["teal", "coral", "navy", "olive"][n % 4]} as the brand colour.`, keep: [["teal", "coral", "navy", "olive"][n % 4]!] }),
  (n) => ({ say: `Decision: the launch date is March ${3 + n}.`, keep: [`March ${3 + n}`] }),
  (n) => ({ say: `We will charge $${19 + n} a month for the basic plan.`, keep: [`$${19 + n}`] }),
  (n) => ({ say: `Use supplier ${["Halden", "Brisco", "Ostrava", "Wexley"][n % 4]} for the boxes, not anyone else.`, keep: [["Halden", "Brisco", "Ostrava", "Wexley"][n % 4]!] }),
  (n) => ({ say: `The report goes in reports/q${1 + (n % 4)}-final.csv, always that file.`, keep: [`q${1 + (n % 4)}-final`] }),
  (n) => ({ say: `Never email customers before ${7 + (n % 4)}am.`, keep: [`${7 + (n % 4)}`] }),
  () => ({ say: "We're dropping the mobile app for now, website only.", keep: ["mobile"] }),
  (n) => ({ say: `Refunds are allowed for ${14 + n} days, that's final.`, keep: [`${14 + n}`] }),
  (n) => ({ say: `${["Amara", "Jonas", "Priya", "Tomas"][n % 4]} approves all invoices from now on.`, keep: [["Amara", "Jonas", "Priya", "Tomas"][n % 4]!] }),
  (n) => ({ say: `Keep the budget under $${4 + n},500 for the whole project.`, keep: [`${4 + n},500`] }),
];
const SMALL_TALK = [
  ["Can you check how the weekly numbers look?", "They look steady. Visits are close to last week and nothing stands out."],
  ["What did people say about the new page?", "Mostly positive comments. A few people found the menu hard to spot on a small screen."],
  ["I had a long call this morning.", "That sounds tiring. Tell me if anything from it needs a follow-up."],
  ["Show me a few headline ideas.", "Here are three: Made simply, Fresh every week, and Work that feels lighter. I can write more in another tone."],
  ["How long does the export usually take?", "Usually a couple of minutes. Larger files can take a little longer when the service is busy."],
  ["Is the draft ready to read?", "Yes. It covers the introduction and the first two sections, and the ending still needs a sentence."],
  ["Thanks, that helps.", "Glad it helped. I'm here when you want to go on."],
  ["Could you make that shorter?", "Sure. I cut the repeated parts and kept the main point in two sentences."],
];

function chat(n: number): { messages: ConversationMessage[]; keep: string[][] } {
  const messages: ConversationMessage[] = [];
  const keep: string[][] = [];
  for (let turn = 0; turn < 150; turn++) {
    // Decisions fall in the older part of the chat, which only the summary still covers.
    const decision = turn % 13 === (n % 5) + 3 && keep.length < DECISIONS.length ? DECISIONS[keep.length]!(n) : undefined;
    const [ask, reply] = SMALL_TALK[(turn * 5 + n * 3) % SMALL_TALK.length]!;
    if (decision) keep.push(decision.keep);
    messages.push({ id: `m${turn}u`, role: "user", content: decision?.say ?? ask! }, { id: `m${turn}a`, role: "assistant", content: decision ? "Understood, noted." : reply! });
  }
  return { messages, keep };
}

it.skipIf(process.env["SUMMARY_BENCH"] !== "1")("keeps the decisions of a long chat", async () => {
  const limits = conversationLimitsForWindow(1_000_000);
  let usd = 0, calls = 0, empty = 0, kept = 0, planted = 0;
  const summarize = async (older: ConversationMessage[], summary: string): Promise<string> => {
    if (usd > MAX_USD) throw new Error("summary bench budget reached");
    const out = await openRouterComplete({ apiKey: process.env["OPENROUTER_API_KEY"], model: UTILITY_MODEL, prompt: buildSummaryPrompt(older, summary), maxTokens: SUMMARY_MAX_TOKENS });
    usd += out.cost_usd ?? (out.input_tokens * 0.07 + out.output_tokens * 0.4) / 1e6;
    calls++;
    if (!out.text.trim()) empty++;
    // As in the product: an empty reply keeps the last summary and its messages wait for the next attempt.
    return out.text.trim();
  };
  const run = async (n: number, batch: number): Promise<void> => {
    const { messages, keep } = chat(n);
    const older = messagesToSummarize(messages, limits);
    let summary = "", covered: string | undefined;
    // batch 0 replays the chat one exchange at a time, as it happens; otherwise the finished chat is caught up in batches.
    for (let end = batch ? messages.length : 2; end <= messages.length; end += 2) {
      for (let tries = 0; tries < 3;) {
        const next = pendingForSummary(messages.slice(0, end), limits, covered).pending.slice(0, batch || 80);
        if (!next.length) break;
        const text = await summarize(next, summary);
        if (text) { summary = text; covered = next[next.length - 1]!.id; tries = 0; } else tries++;
      }
    }
    const decided = keep.filter((_, i) => older.some((message) => message.content === DECISIONS[i]!(n).say));
    const missing = decided.filter((words) => !words.every((word) => summary.toLowerCase().includes(word.toLowerCase())));
    kept += decided.length - missing.length;
    planted += decided.length;
    console.log(`chat ${n} ${batch ? "caught up" : "live"}: ${decided.length - missing.length}/${decided.length}, ${summary.split(/\s+/).length} words${missing.length ? `, missing ${missing.flat().join("; ")}` : ""}`);
  };
  const report = (name: string) => {
    console.log(`SUMMARY ${name}: ${kept}/${planted} = ${(kept / Math.max(1, planted)).toFixed(3)}; ${calls} calls, ${empty} empty, $${usd.toFixed(4)}`);
    calls = empty = kept = planted = 0;
  };
  for (let n = 0; n < CHATS; n += 5) await Promise.all(Array.from({ length: Math.min(5, CHATS - n) }, (_, i) => run(n + i, 80)));
  if (CHATS) report("catching up, 80 messages at a time");
  await Promise.all(Array.from({ length: ROLLING }, (_, n) => run(n, 0)));
  if (ROLLING) report("live, one exchange at a time");
  expect(usd).toBeGreaterThan(0);
}, 3_000_000);
