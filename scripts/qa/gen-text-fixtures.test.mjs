import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { renderTextFixtures, writeTextFixtures } from "./gen-text-fixtures.mjs";

test("text fixture generators are deterministic and cover required Unicode and attack vectors", async () => {
  const first = renderTextFixtures();
  assert.deepEqual(renderTextFixtures(), first);
  assert.equal(await readFile("tests/fixtures/i18n/corpus.json", "utf8"), first.i18n);
  assert.equal(await readFile("tests/fixtures/attacks/synthetic.jsonl", "utf8"), first.attacks);
  assert.equal(await readFile("tests/fixtures/channels/synthetic.json", "utf8"), first.channels);
  const i18n = JSON.parse(first.i18n);
  assert.ok(["rtl", "cjk", "emoji_zwj", "combining", "long_word", "mixed_scripts", "filename"].every((category) => i18n.cases.some((item) => item.category === category)));
  assert.equal(first.attacks.trim().split("\n").length, 7);
  const channels = JSON.parse(first.channels);
  assert.ok(channels.cases.some((item) => item.ordering === "duplicate"));
  assert.ok(channels.cases.some((item) => item.ordering.startsWith("out_of_order")));
  assert.ok(channels.cases.some((item) => item.ordering === "malformed"));
  const dir = await mkdtemp(path.join(os.tmpdir(), "naelao-text-fixtures-"));
  try {
    await writeTextFixtures({ i18nPath: path.join(dir, "i18n.json"), attacksPath: path.join(dir, "attacks.jsonl"), channelsPath: path.join(dir, "channels.json") });
    assert.equal(await readFile(path.join(dir, "i18n.json"), "utf8"), first.i18n);
    assert.equal(await readFile(path.join(dir, "attacks.jsonl"), "utf8"), first.attacks);
    assert.equal(await readFile(path.join(dir, "channels.json"), "utf8"), first.channels);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
