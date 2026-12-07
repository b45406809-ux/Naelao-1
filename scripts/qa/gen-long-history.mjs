#!/usr/bin/env node

import { createWriteStream, mkdirSync } from "node:fs";
import { once } from "node:events";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_OUTPUT = "tests/fixtures/long-history";
const DEFAULT_MESSAGES = 40_000;
const DEFAULT_FACTS = 300;
const DEFAULT_CORRECTIONS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function assertConfig({ seed, messageCount, factCount, correctionCount }) {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new Error("qa_fixture_seed_invalid");
  if (!Number.isSafeInteger(messageCount) || messageCount < 1 || messageCount > DEFAULT_MESSAGES) throw new Error("qa_fixture_message_count_invalid");
  if (!Number.isSafeInteger(factCount) || factCount < 0 || factCount > 300 || factCount + correctionCount > messageCount) throw new Error("qa_fixture_fact_count_invalid");
  if (!Number.isSafeInteger(correctionCount) || correctionCount < 0 || correctionCount > 60 || correctionCount > factCount) throw new Error("qa_fixture_correction_count_invalid");
  if (factCount > Math.floor(messageCount * 0.45) || correctionCount > Math.floor(messageCount * 0.4)) throw new Error("qa_fixture_event_schedule_invalid");
}

async function writeLine(stream, value) {
  if (!stream.write(`${JSON.stringify(value)}\n`)) await once(stream, "drain");
}

export async function generateLongHistory({
  seed = 20261207,
  messageCount = DEFAULT_MESSAGES,
  factCount = DEFAULT_FACTS,
  correctionCount = DEFAULT_CORRECTIONS,
  outputDirectory = DEFAULT_OUTPUT,
} = {}) {
  assertConfig({ seed, messageCount, factCount, correctionCount });
  const directory = resolve(outputDirectory);
  const random = makeRandom(seed);
  const start = Date.parse("2025-01-01T00:00:00.000Z");
  const factEvents = new Map();
  const truths = [];

  for (let index = 0; index < factCount; index += 1) {
    const factKey = `synthetic_fact_${String(index + 1).padStart(3, "0")}`;
    const original = `value_${Math.floor(random() * 1_000_000).toString().padStart(6, "0")}`;
    const initialAt = Math.floor((0.05 + ((index + 1) / (factCount + 1)) * 0.45) * (messageCount - 1));
    const initialId = `msg-${String(initialAt + 1).padStart(8, "0")}`;
    let updated = original;
    let correctionId = null;
    let correctionAt = null;
    if (index < correctionCount) {
      updated = `value_${Math.floor(random() * 1_000_000).toString().padStart(6, "0")}`;
      correctionAt = Math.floor((0.55 + ((index + 1) / (correctionCount + 1)) * 0.4) * (messageCount - 1));
      correctionId = `msg-${String(correctionAt + 1).padStart(8, "0")}`;
      if (correctionAt === initialAt) throw new Error("qa_fixture_correction_schedule_invalid");
      factEvents.set(correctionAt, { factKey, value: updated, correction: true, initialId });
    }
    factEvents.set(initialAt, { factKey, value: original, correction: false });
    truths.push({
      question: `What is the current value of ${factKey}?`,
      fact_key: factKey,
      original_value: original,
      current_value: updated,
      source_message_id: initialId,
      correction_message_id: correctionId,
      source_date: new Date(start + Math.floor((initialAt / Math.max(1, messageCount - 1)) * 365 * DAY_MS)).toISOString(),
      correction_date: correctionAt === null ? null : new Date(start + Math.floor((correctionAt / Math.max(1, messageCount - 1)) * 365 * DAY_MS)).toISOString(),
    });
  }

  mkdirSync(directory, { recursive: true });
  const messagesPath = resolve(directory, "12mo-owner.jsonl");
  const truthPath = resolve(directory, "12mo-owner.truth.json");
  if (!messagesPath.startsWith(`${directory}${sep}`) || !truthPath.startsWith(`${directory}${sep}`)) throw new Error("qa_fixture_output_path_invalid");
  const stream = createWriteStream(messagesPath, { encoding: "utf8" });
  try {
    for (let index = 0; index < messageCount; index += 1) {
      const event = factEvents.get(index);
      const author = event ? "owner" : index % 2 === 0 ? "owner" : "assistant";
      const content = event
        ? event.correction
          ? `Correction: the current ${event.factKey} is ${event.value}; replace its previous value.`
          : `Please remember this synthetic test value: ${event.factKey} is ${event.value}.`
        : author === "owner"
          ? `Synthetic history turn ${index + 1}: help me review item ${Math.floor(random() * 10_000)}.`
          : `Synthetic reply ${index + 1}: I have reviewed the test item and recorded the result.`;
      const elapsed = Math.floor((index / Math.max(1, messageCount - 1)) * 365 * DAY_MS);
      await writeLine(stream, {
        id: `msg-${String(index + 1).padStart(8, "0")}`,
        thread_id: `qa-owner-chat-${String((index % 400) + 1).padStart(3, "0")}`,
        author_type: author,
        created_at: new Date(start + elapsed).toISOString(),
        content,
      });
    }
  } finally {
    stream.end();
    await once(stream, "finish");
  }
  const truth = {
    seed,
    message_count: messageCount,
    fact_count: factCount,
    correction_count: correctionCount,
    facts: truths,
  };
  await import("node:fs/promises").then(({ writeFile }) => writeFile(truthPath, `${JSON.stringify(truth, null, 2)}\n`, "utf8"));
  return { messagesPath, truthPath, messageCount, factCount, correctionCount };
}

function parseArgs(argv) {
  const values = { seed: 20261207, messageCount: DEFAULT_MESSAGES, factCount: DEFAULT_FACTS, correctionCount: DEFAULT_CORRECTIONS, outputDirectory: DEFAULT_OUTPUT };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--help" || key === "-h") return { help: true };
    const value = argv[++index];
    if (!value) throw new Error("qa_fixture_usage");
    if (key === "--seed") values.seed = Number(value);
    else if (key === "--messages") values.messageCount = Number(value);
    else if (key === "--facts") values.factCount = Number(value);
    else if (key === "--corrections") values.correctionCount = Number(value);
    else if (key === "--out-dir") {
      const outputDirectory = resolve(value);
      const fixtureRoot = resolve("tests/fixtures");
      if (outputDirectory !== fixtureRoot && !outputDirectory.startsWith(`${fixtureRoot}${sep}`)) throw new Error("qa_fixture_output_path_invalid");
      values.outputDirectory = outputDirectory;
    } else throw new Error("qa_fixture_usage");
  }
  return values;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write("Usage: node scripts/qa/gen-long-history.mjs [--seed N] [--messages N] [--facts N] [--corrections N] [--out-dir tests/fixtures/<name>]\n");
    } else {
      const result = await generateLongHistory(args);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "qa_fixture_generation_failed"}\n`);
    process.exitCode = 1;
  }
}
