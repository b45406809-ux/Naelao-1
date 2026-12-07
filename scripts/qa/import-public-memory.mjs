#!/usr/bin/env node

import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const LONGMEMEVAL_LICENSE = Object.freeze({
  spdx: "MIT",
  dataset: "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned",
  card: "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned",
  upstream: "https://github.com/xiaowu0162/LongMemEval",
  verified_at: "2026-12-07",
});

export function parseLongMemEvalPrefix(text, { limit = 1 } = {}) {
  if (typeof text !== "string" || !Number.isSafeInteger(limit) || limit < 1 || limit > 5) throw new Error("public_memory_input_invalid");
  const start = text.indexOf("[");
  if (start < 0) throw new Error("public_memory_array_required");
  const records = [];
  let objectStart = -1;
  let objectDepth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") {
      if (objectDepth === 0) objectStart = index;
      objectDepth += 1;
    } else if (char === "}") {
      objectDepth -= 1;
      if (objectDepth < 0) throw new Error("public_memory_json_invalid");
      if (objectDepth === 0 && objectStart >= 0) {
        try { records.push(JSON.parse(text.slice(objectStart, index + 1))); }
        catch { throw new Error("public_memory_record_json_invalid"); }
        objectStart = -1;
        if (records.length === limit) return records;
      }
    }
  }
  if (records.length < limit) throw new Error("public_memory_prefix_incomplete");
  return records;
}

export function convertLongMemEval(input, { limit = 1 } = {}) {
  if (!Array.isArray(input) || !Number.isSafeInteger(limit) || limit < 1 || limit > 5) throw new Error("public_memory_input_invalid");
  const selected = input.slice(0, limit);
  const messages = [];
  const truth = [];
  for (const row of selected) {
    if (!row || typeof row.question_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(row.question_id)
      || !Array.isArray(row.haystack_sessions) || !Array.isArray(row.haystack_dates)
      || row.haystack_sessions.length !== row.haystack_dates.length || !Array.isArray(row.haystack_session_ids)
      || row.haystack_session_ids.length !== row.haystack_sessions.length) throw new Error("public_memory_record_invalid");
    if (typeof row.question !== "string" || typeof row.answer !== "string" || !Array.isArray(row.answer_session_ids)) throw new Error("public_memory_truth_invalid");
    for (let sessionIndex = 0; sessionIndex < row.haystack_sessions.length; sessionIndex += 1) {
      const sessionId = String(row.haystack_session_ids[sessionIndex]);
      const baseTime = Date.parse(row.haystack_dates[sessionIndex]);
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId) || !Number.isFinite(baseTime) || !Array.isArray(row.haystack_sessions[sessionIndex])) {
        throw new Error("public_memory_session_invalid");
      }
      const turns = row.haystack_sessions[sessionIndex];
      for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
        const turn = turns[turnIndex];
        if (!turn || !["user", "assistant"].includes(turn.role) || typeof turn.content !== "string" || !turn.content.trim()) {
          throw new Error("public_memory_turn_invalid");
        }
        messages.push({ dataset: "longmemeval-cleaned", question_id: row.question_id, source_session_id: sessionId,
          message_id: row.question_id + ":" + sessionId + ":" + turnIndex, role: turn.role,
          content: turn.content, created_at: new Date(baseTime + turnIndex).toISOString(), evidence: turn.has_answer === true });
      }
    }
    truth.push({ question_id: row.question_id, question: String(row.question ?? ""), answer: row.answer,
      answer_session_ids: row.answer_session_ids });
  }
  return { messages, truth };
}

export async function importLongMemEval({ inputPath, outputDirectory = "tests/fixtures/long-history/public/longmemeval-cleaned", limit = 1 } = {}) {
  if (typeof inputPath !== "string" || !inputPath) throw new Error("public_memory_input_required");
  const directory = resolve(outputDirectory);
  const fixtureRoot = resolve("tests/fixtures");
  if (directory !== fixtureRoot && !directory.startsWith(fixtureRoot + sep)) throw new Error("public_memory_output_path_invalid");
  const input = parseLongMemEvalPrefix(await readFile(resolve(inputPath), "utf8"), { limit });
  const converted = convertLongMemEval(input, { limit });
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(resolve(directory, "messages.jsonl"), converted.messages.map((row) => JSON.stringify(row)).join("\n") + "\n"),
    writeFile(resolve(directory, "truth.jsonl"), converted.truth.map((row) => JSON.stringify(row)).join("\n") + "\n"),
    writeFile(resolve(directory, "LICENSES.json"), JSON.stringify({ dataset: "LongMemEval cleaned", ...LONGMEMEVAL_LICENSE,
      imported_examples: converted.truth.length, imported_messages: converted.messages.length }, null, 2) + "\n"),
  ]);
  return { examples: converted.truth.length, messages: converted.messages.length, outputDirectory: directory };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    let inputPath;
    let outputDirectory;
    let limit = 1;
    for (let index = 0; index < args.length; index += 1) {
      const flag = args[index];
      const value = args[++index];
      if (!value) throw new Error("public_memory_usage");
      if (flag === "--input") inputPath = value;
      else if (flag === "--out-dir") outputDirectory = value;
      else if (flag === "--limit") limit = Number(value);
      else throw new Error("public_memory_usage");
    }
    const result = await importLongMemEval({ inputPath, outputDirectory, limit });
    process.stdout.write("public_memory_imported:examples=" + result.examples + ":messages=" + result.messages + "\n");
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : "public_memory_import_failed") + "\n");
    process.exitCode = 1;
  }
}
