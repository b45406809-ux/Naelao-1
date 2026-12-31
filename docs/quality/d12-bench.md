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

## B9 after the signing-key caches (2026-12-28)

1,000 customers x 3 messages, stubbed model (800 ms), one Durable Object in Node on the session container:
p50 2.18 s / p95 2.90 s and p50 2.16 s / p95 2.97 s (before: p95 3.6 s). A CPU profile showed about 2 s of
10 s spent deriving and importing the same signing keys per message, and about 1 s recompiling SQL in the test
double (real Durable Object SQLite keeps compiled statements). Both removed. The margin is thin; sharding (D12.8.10)
remains the way to more headroom.

## B9 with customer chats split (2026-12-30, $0)

D12.M3.3 is built (`communications/customer-shards.ts`, `CUSTOMER_CHAT_SHARDS`; 16 on staging, unset in production).
The load test now runs both ways. 1,000 customers x 3 messages, 3,000 of 3,000 answered once each in both:
not split p95 3.27 s, split 4 ways p95 2.98 s. One Node process runs every object, so this does not show the gain
of objects running side by side on Cloudflare; it shows nothing is lost or doubled. Each handler's own concurrency
limit now applies per part. A customer who wrote before the split starts a fresh history; the old chat stays in the
owner's inbox.

## B8 support resolution (2026-12-29)

500 tickets sampled from the Bitext customer-support set; DeepSeek V4.1 Flash 1214 answered, GLM 5.3 Flash judged
(`scripts/qa/support-resolution-bench.mjs`). 500 graded, 0 failed, $0.034 (provider-reported).

**58.4% resolved, 38.8% escalated to a person. Target 60% or more: missed by 1.6 points.** Lowest intents: complaint
0%, switch account 6%, check cancellation fee 11%, create and delete account 21%, track refund 28% — mostly cases the
prompt sends to a person. Limits: a generic company policy, one turn, one judge model. The owner's 10% spot check
(50 rows) is still to do.

## B8 follow-up (2026-12-31, no model calls, $0)

**No rerun; B8 stays 58.4%.** The session had no OpenRouter key and its network refused `openrouter.ai` and
`huggingface.co` (the ticket set). The 2026-12-29 rows (`b8.json`) are not in the repo or this container, so the 50-row
spot check could not be written either. To finish: in a session with both hosts and a key, run the harness; it now
writes `b8-spot-check.md` (a seeded random 10%; before, every 10th row in completion order) to copy to
`docs/quality/d12-b8-spot-check.md`.

From reading the harness, not from the rows:

- It tests a model with its own prompt and the sample policy, not the product's customer answering code, so a score
  change there says nothing about the product.
- Escalations count as unresolved, including complaints, which the policy says must go to a person (0% by design).
- To check against the rows before changing anything: the policy reads "switch account" as signing in with another
  email, which may not be what those tickets ask (6% resolved). Rewriting the policy to fit would be tuning to the set.

## B8 rerun (2026-12-31, $0.041)

500 of 500 graded, same harness, models and seed as 2026-12-29: **61.2% resolved, 36.4% escalated** (before: 58.4%).
Nothing was tuned, so treat the difference as run-to-run variation around the 60% target, not a fix. Run by a one-off
Actions job (the key is an Actions secret). Rows: `evidence/w6-b8-2026-12-31.json`. The owner's 50-row check
(`d12-b8-spot-check.md`) is still open, so the leaf is not done.

## D12.8.10 split customer chat on staging (2026-12-31, $0)

`scripts/staging-sharded-chat-check.mjs` at `8f0a15b`: four customers' signed Slack webhooks went to four different
parts; 4 of 4 appeared in the joined inbox with the handler's reply. No model call, nothing left Naelao. The first
try found that the inbox route refuses an installation id over 160 characters, which a longer extension id reaches
(the check now uses a short one; not fixed in the product).

## B8 through Naelao's own answering (2026-12-31)

The earlier B8 scores (58.4%, 61.2%, and 59.3% on the marks) came from a prompt written in the harness, not from Naelao.
They are not product scores. `PRODUCT=1` now answers with `GatewayReasoner.answerExternal`.

- Sample of 10: 6 resolved; 3 replies stopped mid-sentence, because the output limit also had to hold the model's thinking.
  Fixed: the limit leaves room for thinking, and a reply that still runs out goes to a person.
- The 50 marked questions, after the fix: judge 88%, Claude's marks 80% (target 60%), none cut off, $0.016.
  Rows: `d12-b8-product-check.md`. One reply promised to pass the request on; the prompt now forbids that (not re-run).
- **The full 500 (owner's yes, $0.172): 80.2% resolved, 15.2% handed to a person, none cut off, 500 graded.** Target 60%: met.
  Judge's figure. On the 50 marked questions (an earlier run of the same tickets, before the no-promise line) Claude's marks
  were 8 points under the judge's; scaled the same way this is about 73%. No person spot-checked these replies.
