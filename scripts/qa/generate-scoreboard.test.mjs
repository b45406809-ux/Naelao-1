import assert from "node:assert/strict";
import test from "node:test";
import { latestJourneyResults, renderScoreboard } from "./generate-scoreboard.mjs";

test("scoreboard reports documented support without inventing benchmark outcomes", () => {
  const output = renderScoreboard({ asOf: "2026-12-07", comparators: {
    hermes: { version: "v1", sources: [] }, openclaw: { version: "v2", sources: [] }, grok_bot: { version: "Grok 1", sources: [] },
  }, capabilities: [{ id: "C-01", outcome: "Example", naelao_status: "partial", next_action: "measure locally", comparators: {
    hermes: { support: "partial", source: "https://example.test/hermes" },
    openclaw: { support: "yes", source: "https://example.test/openclaw" },
    grok_bot: { support: "yes", source: "https://example.test/grok" },
  } }] });
  assert.match(output, /Naelao value\/status/);
  assert.match(output, /openclaw v2; documented support: yes/);
  assert.match(output, /grok_bot Grok 1; documented support: yes/);
  assert.match(output, /Plan required — 2026-12-07: measure locally/);
  assert.doesNotMatch(output.split("\n").find((line) => line.startsWith("| C-01 |")), /matched|beaten/i);
});

test("scoreboard requires an explicit date for its dated next actions", () => {
  assert.throws(() => renderScoreboard({ asOf: "today", comparators: {}, capabilities: [] }), /scoreboard_input_invalid/);
});

test("scoreboard lists the latest result per journey case in case order", () => {
  const latest = latestJourneyResults([
    { case_id: "J3.1", status: "failed", started_at: "2026-12-13T22:32:51Z", error: "expect_text_failed" },
    { case_id: "J10.2", status: "blocked", started_at: "2026-12-13T22:00:00Z", error: "requires W4: later" },
    { case_id: "J3.1", status: "passed", started_at: "2026-12-13T22:35:39Z", evidence: "staging-live", assertions: [{}, {}] },
    { case_id: "J1.3", status: "passed", started_at: "2026-12-13T22:31:12Z", evidence: "staging-live", assertions: [{}] },
    { status: "ignored" },
  ]);
  assert.deepEqual(latest.map((record) => [record.case_id, record.status]), [["J1.3", "passed"], ["J3.1", "passed"], ["J10.2", "blocked"]]);
  const output = renderScoreboard({ capabilities: [], comparators: {}, journeyResults: latest, asOf: "2026-12-13" });
  assert.match(output, /2 passed, 0 failed, 1 blocked by a later wave, of 3 cases/);
  assert.match(output, /\| J3\.1 \| passed \| staging-live \| 2026-12-13 \| 2 assertions \|/);
  assert.match(output, /\| J10\.2 \| blocked \| — \| 2026-12-13 \| requires W4: later \|/);
  assert.doesNotMatch(renderScoreboard({ capabilities: [], comparators: {}, asOf: "2026-12-13" }), /## Journeys/);
});
