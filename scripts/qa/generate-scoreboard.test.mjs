import assert from "node:assert/strict";
import test from "node:test";
import { renderScoreboard } from "./generate-scoreboard.mjs";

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
