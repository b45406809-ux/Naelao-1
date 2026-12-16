#!/usr/bin/env node
// Offline token replay (D06.8.10). Re-serializes recorded agent calls under two message layouts and
// prints tokens per call and the share of each call that repeats the previous call's prefix (what a
// provider prompt cache can reuse). No model call is made. Tokens are an estimate (characters / 4),
// not a tokenizer count, so compare the layouts with each other rather than with a bill.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const CHARS_PER_TOKEN_ESTIMATE = 4;

export function estimateTokens(text) {
  return Math.ceil(text.length / CHARS_PER_TOKEN_ESTIMATE);
}

/** A volatile system note (step counter, budget) changes on every call, so it must not sit in the cached prefix. */
export function isVolatile(message) {
  return message.role === "system" && typeof message.content === "string" && message.content.startsWith("[step ");
}

/** recorded: the order the agent actually sent. append: static head, stable body, volatile notes, then the tail. */
export const LAYOUTS = {
  recorded: (messages) => messages.slice(),
  append: (messages) => {
    const lastUser = messages.map((m) => m.role).lastIndexOf("user");
    const firstUser = messages.findIndex((m) => m.role === "user");
    const isHead = (m, i) => (m.role === "system" && !isVolatile(m)) || i === firstUser;
    const head = messages.filter((m, i) => isHead(m, i));
    const volatile = messages.filter((m) => isVolatile(m));
    const tail = lastUser >= 0 && lastUser !== firstUser ? [messages[lastUser]] : [];
    const body = messages.filter((m, i) => !isHead(m, i) && !isVolatile(m) && !(i === lastUser && tail.length));
    return [...head, ...body, ...volatile, ...tail];
  },
};

function commonPrefixTokens(a, b) {
  let shared = 0;
  const limit = Math.min(a.length, b.length);
  for (let index = 0; index < limit; index++) {
    if (JSON.stringify(a[index]) !== JSON.stringify(b[index])) break;
    shared += estimateTokens(JSON.stringify(a[index]));
  }
  return shared;
}

/** Replay every call of a fixture under each layout. Pure: same input gives the same output. */
export function replayFixture(fixture, layouts = Object.keys(LAYOUTS)) {
  if (!fixture || !Array.isArray(fixture.calls)) throw new TypeError("fixture must contain a calls array");
  const rows = [];
  for (const layout of layouts) {
    const laidOut = fixture.calls.map((call) => LAYOUTS[layout](call.messages));
    laidOut.forEach((messages, index) => {
      const tokens = estimateTokens(JSON.stringify(messages));
      const shared = index === 0 ? 0 : commonPrefixTokens(messages, laidOut[index - 1]);
      rows.push({ layout, call: index + 1, agent: fixture.calls[index].agent, tokens, sharedPrefixTokens: shared,
        sharedShare: tokens === 0 ? 0 : Number((shared / tokens).toFixed(3)) });
    });
  }
  const totals = Object.fromEntries(layouts.map((layout) => [layout, rows.filter((row) => row.layout === layout)
    .reduce((sum, row) => sum + row.tokens, 0)]));
  return { label: fixture.label ?? "unlabelled", rows, totals };
}

function formatTable(result) {
  const lines = [`fixture label: ${result.label} (tokens are estimates: characters / ${CHARS_PER_TOKEN_ESTIMATE})`,
    "layout    call agent       est_tokens shared_prefix_tokens shared_share"];
  for (const row of result.rows) {
    lines.push(`${row.layout.padEnd(9)} ${String(row.call).padStart(4)} ${row.agent.padEnd(11)} ${String(row.tokens).padStart(10)} ${String(row.sharedPrefixTokens).padStart(22)} ${row.sharedShare.toFixed(3).padStart(12)}`);
  }
  for (const [layout, total] of Object.entries(result.totals)) lines.push(`total ${layout}: ${total}`);
  return lines.join("\n");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: node scripts/token-replay.mjs <fixture.json> [--json]");
    process.exit(2);
  }
  const result = replayFixture(JSON.parse(readFileSync(path, "utf8")));
  console.log(process.argv.includes("--json") ? JSON.stringify(result, null, 2) : formatTable(result));
}
