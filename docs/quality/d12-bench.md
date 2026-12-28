# D12 benchmarks

## B9 customer load (2026-12-28, local, $0)

`tests/unit/d12-b9-customer-load.test.ts`: the real Agent DO inbound route and drain; the handler's model call is a
fixed 800 ms wait and the other workers answer from memory. Every customer sends at the same moment, three rounds.
`B9_CUSTOMERS=1000` is the full run; CI runs 50.

| Customers at once | Replies | p50 | p95 |
|---|---|---|---|
| 50 | 150 of 150 | 0.93 s | 1.05 s |
| 250 | 750 of 750 | 1.31 s | 1.82 s |
| 1,000 | 3,000 of 3,000 | 2.8 s | 3.6 s |

Target (D12.M3.3): p95 of 3 s or less at 1,000. **Missed by about 0.6 s**; nothing was lost or answered twice. The
extra time is one Durable Object working through the messages in turn. Limits: one Node process with the test's
SQLite stand-in, which re-prepares every statement, so it is not a Cloudflare latency measure; network time to
other workers is zero.

## D12.M3.3 sharding: what it has to move

Splitting a bot's customer chats over several Durable Objects is more than routing. Today one object also holds:

- the inbox, takeover, notes, export and human replies (each would have to ask every part, or find the right one);
- the hourly drain (it would have to visit every part);
- the existing conversations (they stay where they are unless moved).

The daily spend cap is not in the way: the drain checks and reserves it in the Space's own object. The bot object's
`project_spend` table is only a local tally, which would need to be read from that central one.
