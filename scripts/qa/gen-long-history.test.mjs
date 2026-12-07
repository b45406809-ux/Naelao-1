import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateLongHistory } from "./gen-long-history.mjs";

test("long-history generator is deterministic and emits correction ground truth", async () => {
  const directory = await mkdtemp(join(tmpdir(), "naelao-long-history-"));
  try {
    const first = await generateLongHistory({ seed: 42, messageCount: 80, factCount: 8, correctionCount: 3, outputDirectory: join(directory, "first") });
    const second = await generateLongHistory({ seed: 42, messageCount: 80, factCount: 8, correctionCount: 3, outputDirectory: join(directory, "second") });
    const messages = await readFile(first.messagesPath, "utf8");
    const repeated = await readFile(second.messagesPath, "utf8");
    const truth = JSON.parse(await readFile(first.truthPath, "utf8"));
    const rows = messages.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(messages, repeated);
    assert.equal(rows.length, 80);
    assert.equal(truth.facts.length, 8);
    assert.equal(truth.facts.filter((fact) => fact.correction_message_id).length, 3);
    for (const fact of truth.facts.filter((item) => item.correction_message_id)) {
      const source = rows.find((row) => row.id === fact.source_message_id);
      const correction = rows.find((row) => row.id === fact.correction_message_id);
      assert.match(source.content, new RegExp(`${fact.fact_key} is ${fact.original_value}`));
      assert.match(correction.content, new RegExp(`current ${fact.fact_key} is ${fact.current_value}`));
      assert.ok(correction.created_at > source.created_at);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("long-history generator rejects counts that cannot represent the requested facts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "naelao-long-history-invalid-"));
  try {
    await assert.rejects(generateLongHistory({ messageCount: 5, factCount: 4, correctionCount: 2, outputDirectory: directory }), /qa_fixture_fact_count_invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
