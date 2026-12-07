import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { convertLongMemEval, importLongMemEval, LONGMEMEVAL_LICENSE, parseLongMemEvalPrefix } from "./import-public-memory.mjs";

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
