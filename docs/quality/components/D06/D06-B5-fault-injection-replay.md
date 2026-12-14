id: D06.B5              catalog: —          owner-domain: D06 Agent loop
contract: Spec §10 D06.4 failure table — 5xx retried twice then give_up naming the error; 429 honours retry-after; a truncated stream gets one non-streamed retry; malformed tool JSON is repaired once; a reasoning model that emits no decision is repaired once, then gives up with "model returned no decision".
callers: `GatewayReasoner.decide()` (`workers/agents/src/script-engine/reasoner.ts`) on every agent-loop turn.
stores: none (volatile per-run provider assistant state only).
tests: `workers/agents/src/script-engine/fault-injection-replay.test.ts` replays the recorded OpenRouter fixtures in `tests/fixtures/providers/openrouter/` (server-error-5xx, rate-limit-429, truncated-stream, malformed-tool-json, normal) plus one derived reasoning-only reply (normal.json with empty content and long reasoning) through the real reasoner with a fetcher stub and fake timers. `tests/unit/reasoner-tool-calling.test.ts` "still gives up honestly when the model returns truly nothing" now asserts the spec wording.
cost classes used: T0 local Vitest (mock: recorded fixtures, no network)
metrics: replay suite 6/6, stable 8/8 under concurrent load after D-069 (waits recorded, 429 = 2,500 ms); D06.4 T0 rows in `d06-failure-table.test.ts` 4/4 (50 parallel calls → first only + one-time note, D-068; `naelao:` prefix stripped on every decision path) (the reasoning-only case failed before the fix); reasoner tool-calling + streaming 84/84; Agents suite 2958 passed / 7 skipped; Agents typecheck clean.
defects: D-068 (ignored parallel calls had no note) — fixed; D-069 (replay test fake-timer stall) — fixed; D-065 (empty reasoning-only reply gave up with the parser string "unparseable reasoner output: no JSON object…" instead of "model returned no decision") — fixed.
rulings: an empty reply after the single repair gives up with "model returned no decision", suffixed "(its output was reasoning only)" when the provider returned reasoning; a non-empty truncated `{…` reply keeps the parser message, because the model did emit something — cost if wrong: one wording change in the give_up string.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: none; behaviour other than the wording already matched the spec.
status: closed (T0, recorded-fixture replay).
