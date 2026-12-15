import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { convertLongMemEval, convertMsc, importLongMemEval, importMsc, LONGMEMEVAL_LICENSE, parseJsonLines, parseLongMemEvalPrefix } from "./import-public-memory.mjs";

const record = { question_id: "q1", question: "What changed?", answer: "Plan changed to Growth.",
  answer_session_ids: ["s1"], haystack_session_ids: ["s1"], haystack_dates: ["2025-01-01"],
  haystack_sessions: [[{ role: "user", content: "We use Free." }, { role: "assistant", content: "Understood." },
    { role: "user", content: "Correction: use Growth.", has_answer: true }]] };

test("LongMemEval import separates timestamped history from answer truth and records MIT attribution", async () => {
  const partial = "[" + JSON.stringify({ text: 'brace } quote " slash \\' }) + ", {\"truncated\":";
  assert.equal(parseLongMemEvalPrefix(partial, { limit: 1 })[0].text, 'brace } quote " slash \\');
  const result = convertLongMemEval([record]);
  assert.equal(result.messages.length, 3);
  assert.deepEqual(result.messages.map((row) => row.role), ["user", "assistant", "user"]);
  assert.equal(result.messages[2].evidence, true);
  assert.deepEqual(result.truth[0].answer_session_ids, ["s1"]);
  assert.equal(LONGMEMEVAL_LICENSE.spdx, "MIT");
  assert.throws(() => convertLongMemEval([{ ...record, haystack_sessions: [] }]), /public_memory_record_invalid/);

  const temp = await mkdtemp(path.join(path.resolve("tests/fixtures"), ".tmp-longmemeval-"));
  try {
    const inputPath = path.join(temp, "input.json");
    await writeFile(inputPath, JSON.stringify([record]));
    const outputDirectory = path.join(temp, "out");
    await importLongMemEval({ inputPath, outputDirectory });
    const messages = await readFile(path.join(outputDirectory, "messages.jsonl"), "utf8");
    const truth = await readFile(path.join(outputDirectory, "truth.jsonl"), "utf8");
    const license = JSON.parse(await readFile(path.join(outputDirectory, "LICENSES.json"), "utf8"));
    assert.equal(messages.trim().split("\n").length, 3);
    assert.equal(JSON.parse(truth).answer, "Plan changed to Growth.");
    assert.equal(license.spdx, "MIT");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("MSC-shaped sessions keep speaker roles, session gaps and persona truth; real data needs a verified licence", async () => {
  const fixture = path.resolve("tests/fixtures/long-history/public/msc-synthetic/input.jsonl");
  const rows = parseJsonLines(await readFile(fixture, "utf8"), { limit: 1 });
  const result = convertMsc(rows, { dataset: "msc-synthetic" });
  assert.equal(result.messages.length, 8);
  assert.deepEqual([...new Set(result.messages.map((row) => row.source_session_id))], ["syn-msc-1-s1", "syn-msc-1-s2", "syn-msc-1-s3"]);
  assert.equal(result.messages[0].role, "user");
  assert.equal(result.messages[1].role, "assistant");
  const sessionStart = (id) => Date.parse(result.messages.find((row) => row.source_session_id === id).created_at);
  assert.equal(sessionStart("syn-msc-1-s2") - sessionStart("syn-msc-1-s1"), 3 * 86_400_000);
  assert.equal(sessionStart("syn-msc-1-s3") - sessionStart("syn-msc-1-s2"), 5 * 3_600_000);
  assert.match(result.truth[0].answer, /Lisbon/);
  assert.deepEqual(result.truth[0].answer_session_ids, ["syn-msc-1-s1", "syn-msc-1-s2"]);
  assert.throws(() => convertMsc([{ ...rows[0], previous_dialogs: [{ dialog: [{ text: "hi" }], time_unit: "eons", time_num: 1 }] }]),
    /public_memory_session_gap_invalid/);
  assert.throws(() => convertMsc([{ ...rows[0], metadata: {} }]), /public_memory_record_invalid/);

  await assert.rejects(importMsc({ inputPath: fixture, outputDirectory: "tests/fixtures/.tmp-msc-refused" }), /msc_license_unverified/);
  const temp = await mkdtemp(path.join(path.resolve("tests/fixtures"), ".tmp-msc-"));
  try {
    const imported = await importMsc({ inputPath: fixture, outputDirectory: path.join(temp, "out"), synthetic: true });
    assert.deepEqual([imported.examples, imported.messages], [1, 8]);
    const license = JSON.parse(await readFile(path.join(temp, "out", "LICENSES.json"), "utf8"));
    assert.equal(license.spdx, "repository-owned");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
