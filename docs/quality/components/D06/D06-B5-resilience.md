# D06-B5 — Resilience and replay

```yaml
id: D06-B5
catalog: [workers/agents/src/script-engine/reasoner-retry.ts, workers/agents/src/do/NaelaoAgentDO.ts]
owner-domain: D06 Agent loop
contract:
  - Retry bounded ordinary 429/502 and transport interruptions according to the existing retry policy.
  - Charge/record usage only for a successful provider receipt; replaying the run must not duplicate usage effects.
  - Exhausted transient failure persists a stable, self-clearing interruption and does not write a success usage event.
callers: [GatewayReasoner, POST /script/run, interrupted-run read/resume]
stores: [run-scoped reservation, canonical project_llm_tokens usage event, interrupted_runs]
tests:
  - workers/agents/src/script-engine/reasoner-retry.test.ts
  - workers/agents/src/do/interrupted-run-checkpoint.test.ts
  - workers/agents/src/do/public-script-run-usage.test.ts
cost-classes: [T0, T1 synthetic fixtures]
metrics:
  - synthetic retry/replay scenarios passed: 16/16 local tests; target 100% of approved scenario set
  - recorded sanitized retry traces replayed: 0; target all required scenarios
defects: []
rulings:
  - Keep provider requests fully mocked for this checkpoint; recorded corpus and live/staging results are separate evidence.
competitors-read: []
claims: []
optimizations-tried: []
status: open
```

## Contract and acceptance

- Existing ordinary retry limits and wait policy remain authoritative; this record changes no retry, rate, cap, model selection or authorization rule.
- A successful retry records one canonical usage event and replay dedupes it; terminal repeated 502 records no success usage and preserves a stable interruption card.
- Partial stream and response-body interruption fixtures preserve partial text while accepting usage only from the successful complete retry.
- Full acceptance still requires approved sanitized recorded traces for the remaining D06-B5 cases; synthetic fixtures do not replace that T1 recorded evidence.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| local (synthetic/model-free) | Node 22.24.0, pinned pnpm 9.12.0; focused Agents Vitest in `/tmp/naelao-w1-current` | 3 files, 16 tests passed; includes bounded 429/network/502 and stream/body-cut retry coverage, public `/script/run` usage dedupe, and terminal interruption replay | 2026-12-13 |
| local | `@agentport/sdk` dependency build followed by Agents `tsc --noEmit` | passed | 2026-12-13 |

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| covered synthetic retry/replay assertions | 16/16 tests pass | 100% of approved scenario set | not measured | Vitest mocked Responses, provider fully mocked |
| approved sanitized recorded traces | 0 replayed | all D06-B5 trace cases | not measured | blocked on approved corpus and schema |

## Defects and rulings

- Open defects: none identified in this bounded fixture slice.
- Resume condition: continue D06-B5 recorded-trace acceptance when the owner-approved sanitized fault-injection traces and their request/usage linkage metadata are available. The earlier `t34` token-replay corpus/schema blocker remains distinct.
- Staging-live acceptance requires the approved QA run identity and exact deployed revision; no staging run is represented here.

## Closure

- Zero open S0/S1 defects: not assessed for the full D06 leaf.
- S2/S3 disposition: not assessed for the full D06 leaf.
- Contract clauses pinned by tests: bounded local retry, successful usage once, replay dedupe, and terminal interruption for the exercised synthetic cases.
- Extreme scenarios run: repeated 502 exhaustion and cut-response retry locally; full approved matrix remains open.
- Metrics target met or plateau recorded: no.
- Competitor comparison recorded: no.
- Staging-live evidence for user-visible behavior: no.
- Closed date: open.
