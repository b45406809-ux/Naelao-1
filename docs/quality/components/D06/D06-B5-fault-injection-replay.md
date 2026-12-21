id: D06.B5              catalog: —          owner-domain: D06 Agent loop
contract: Spec §10 D06.4 failure table — 5xx retried twice then give_up naming the error; 429 honours retry-after; a truncated stream gets one non-streamed retry; malformed tool JSON is repaired once; a reasoning model that emits no decision is repaired once, then gives up with "model returned no decision".
callers: `GatewayReasoner.decide()` (`workers/agents/src/script-engine/reasoner.ts`) on every agent-loop turn.
stores: none (volatile per-run provider assistant state only).
tests: `workers/agents/src/script-engine/fault-injection-replay.test.ts` (and `fault-injection-disclosure.test.ts`, D06.8.17) replays the recorded OpenRouter fixtures in `tests/fixtures/providers/openrouter/` (server-error-5xx, rate-limit-429, truncated-stream, malformed-tool-json, normal) plus one derived reasoning-only reply (normal.json with empty content and long reasoning) through the real reasoner with a fetcher stub and fake timers. `tests/unit/reasoner-tool-calling.test.ts` "still gives up honestly when the model returns truly nothing" now asserts the spec wording.
cost classes used: T0 local Vitest (mock: recorded fixtures, no network)
metrics: replay suite 6/6, stable 8/8 under concurrent load after D-069 (waits recorded, 429 = 2,500 ms); D06.4 T0 rows in `d06-failure-table.test.ts` 4/4 (50 parallel calls → first only + one-time note, D-068; `naelao:` prefix stripped on every decision path) (the reasoning-only case failed before the fix); reasoner tool-calling + streaming 84/84; Agents suite 2958 passed / 7 skipped; Agents typecheck clean.
defects: D-068 (ignored parallel calls had no note) — fixed; D-069 (replay test fake-timer stall) — fixed; D-065 (empty reasoning-only reply gave up with the parser string "unparseable reasoner output: no JSON object…" instead of "model returned no decision") — fixed.
rulings: an empty reply after the single repair gives up with "model returned no decision", suffixed "(its output was reasoning only)" when the provider returned reasoning; a non-empty truncated `{…` reply keeps the parser message, because the model did emit something — cost if wrong: one wording change in the give_up string.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: none; behaviour other than the wording already matched the spec.
status: closed (T0, recorded-fixture replay).
- D06.4 T0 rows (2026-12-14, local): 50 parallel tool calls → first only plus a one-time `tool_call_note` (`eae5eb0a5`, D-068); `naelao:` prefix stripped on every decision path (`eae5eb0a5`); reduced disclosure on above 60 operations (`60d3ce234`; ruling: `true` still forces it below 60 and an owner cannot force full above 60 — the miss-streak fallback returns a misled run to full — cost if wrong: large Spaces see fewer op names until T3-4 measures tool choice); request ceiling, conversation and memory sizing count UTF-8 bytes (`b6e8a05ae`, D-070; English estimates unchanged, 50k Chinese chars now trimmed instead of passing at ~15.6k estimated tokens); a 10,000-char soul with 300 fully disclosed ops stays ≤ 32,000 estimated input tokens; 60 s provider latency → final verdict before the deadline, no step past it (pinned, no code change). Suites: d06-failure-table 6/6, request-context-budget 8/8, loop-budget 5/5, progressive disclosure 17/17, agents 2966 passed, related root files 52/52.

## D06.8.17 case map (spec §10 D06.4 extreme-scenario rows)

| Case (spec row) | Test | Before | After | Class |
|---|---|---|---|---|
| (a) Year-old chat, 100k messages, new message → slice bounded, per-call input ≤ 20k tokens | `fault-injection-replay.test.ts` › "a 100k-message chat stays under the per-call input ceiling" (190k window budget, default-size messages) | already passing | passing | T1 (pure slice, no network) |
| (a) worst case: 100k messages, every message long (about 5,000 characters), 1M window | `fault-injection-replay.test.ts` › "worst case: long messages on a 1M window still render at most 20k estimated tokens" | fails: rendered block 28,449 tokens > 20,000 (T0 run, `ceil(bytes / 3.2)`, 24,000 budget) | passing at 19,015 tokens on 1M and 1,048,576 windows (was 28,449 at 24,000): total recent budget lowered 24,000 → 16,400 (D06.4 20k per-call bound, ruling 2026-12-20). Worst over every uniform message length 1..46,200 is 19,879 (length 2,714, production `conversationLimitsForWindow`) | T1 |
| (b) OpenRouter 502 for 40 s → 2 retries, then card "clears on its own" | `fault-injection-replay.test.ts` › "the give_up for a persistent 502 classifies as clears_on_its_own, agent_actionable false" | fails: `classifyFailure` → `unknown`, `clears_on_its_own: false`, `agent_actionable: true` | passing: `rate_limited` patterns now include 502/504, "bad gateway", "gateway timeout" (`packages/events/src/failure-classification.ts`) | T0 replay |
| (c) 300 ops / a run with more than 60 operations → reduced disclosure on automatically | `fault-injection-disclosure.test.ts` › "60 operations stay in full disclosure"; "61 operations turn reduced disclosure on without the opt-in" | already passing | passing | T0 |

Rulings (D06.8.17):
- Ruling: 502 and 504 share `rate_limited`'s rule (clears on its own, not agent-actionable), not a new failure kind — a new kind needs `packages/analytics-schema` changes outside this leaf — why: the card's behaviour is what the row asserts; cost if wrong: the card's label reads "Too many requests", which is inaccurate for a 502.
- Ruling: the 100k row's own test uses ordinary-length messages and the 30-message cap; it proves the bound on the cap, not on size.

Ruling (2026-12-20, lead, D06.4 20k per-call bound): the total recent-window ceiling is 16,400 tokens (was 24,000), so `CONVERSATION_BUDGET_MAX_TOKENS` = 16,400 in `workers/agents/src/script-engine/conversation-context.ts`. The single-message cap still comes from the old 24,000 basis (46,200 characters on 1M, 36,960 on 128k), because `auto-compaction.test.ts` keeps a 36,000-character pasted brief whole. Measured: a full sweep over uniform message lengths 1..46,200 gives 19,879 tokens at 16,400 (16,500 gives 20,001; 17,000 gives 20,603). A 19,200 budget (old 128k value) gives 23,251 tokens, so the 128k window moves to 16,400 too. Cost if wrong: a long pasted block costs more input per call than the bound.

RESOLVED (2026-12-21, owner decision: escape-aware sizing). The recent window now sizes each message by its JSON-escaped length (`jsonEscapedBytes` in `conversation-context.ts`: UTF-8 bytes of the message inside its JSON string literal, so `"` and `\\` and newline cost 2 bytes, other controls 6, lone surrogates 6). The per-message cap (`maxMessageChars`, field name kept) is measured the same way, so the newest message, which is always kept, cannot exceed it either. The total budget stays at 16,400.

Measured worst rendered tokens (`ceil(bytes / 3.2)` of `JSON.stringify(renderConversationForReasoner(ctx))`, 300 uniform messages, every length from 1 to the cap, 1M and 128k windows):

| Message kind | Before (16,400 budget) | After (16,400 budget) |
|---|---|---|
| prose | 19,872 | 19,872 |
| CJK | 43,490 (cap length, newest message kept whole) | 19,853 |
| quotes | 39,516 | 19,869 |
| newlines | 39,516 | 19,869 |
| backslashes | 39,516 | 19,869 |
| emoji | 29,054 | 19,869 |
| mixed (`\"\n季a`) | not measured | 19,869 |

The 16,400 constant does not need to drop: the worst case stays 131 tokens under 20,000 for every kind on both windows. Regression tests: `fault-injection-replay.test.ts` › "worst case: {quote,newline,backslash,cjk,emoji} messages on a {1000000,128000} window render at most 20k estimated tokens" (10 tests; before the fix, 10 failed: quote 37,654 at length 2,709, cjk 21,816 at 23,100, emoji 29,055 at 46,200); `conversation-budget.test.ts` › "counts a quote-heavy message at its JSON-escaped size", "truncates by escaped size…", "sizes a message exactly as its JSON string literal". Prose behaviour is unchanged: ASCII and prose have the same escaped and UTF-8 length, and `auto-compaction.test.ts` still keeps the 36,000-character brief whole. Cost of the change: a long CJK or emoji message is now cut at about a third of its former character count (the cap is in bytes, not UTF-16 units), so a 46,200-byte cap keeps about 15,400 CJK characters rather than 46,200.
