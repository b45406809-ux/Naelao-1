# D16 AgentPort benchmarks (D16.8.9)

## B21 event delivery (2026-12-28, local, $0)

`workers/agentport/src/b21-event-delivery.bench.test.ts` (100 events in CI, `B21_EVENTS=1000` in full): real route
and delivery code on SQLite with all webhook migrations, a simulated clock, every fifth push refused.

| Run | Pushes | Refused | Lost | p95 to arrival |
|---|---|---|---|---|
| 1,000 events, before | 1,250 | 250 | 0 | 240 s |
| 1,000 events, with one quick retry on the arrival push | 1,250 | 250 | 0 | 0 s simulated (about 1 s real: the pause) |

Target (0 lost, p95 ≤ 5 s): met for brief failures. A receiver that stays down is retried by the minute sweep with
doubling gaps, 50 notifications a sweep, so those events arrive minutes later. Not measured: real network latency.

## B18, B19, B20

Not run. B19 needs spend beyond the budget.
