# D12b email benchmarks

## B10, B11, B12 (2026-12-28)

| Bench | What ran | Result | Target |
|---|---|---|---|
| B10 threading | 300 synthetic chains, 1,183 messages, interleaved; replies keep In-Reply-To, References, both or a trimmed list (`workers/email/src/inbound.test.ts`, `B10_CHAINS=300`). The Enron corpus is not available here. | 1,183 of 1,183 in the right thread | pass |
| B11 new-content extraction | Talon's 56 plain-text cases (`scripts/bench/talon-cases.py`, `workers/email/src/b11.bench.test.ts`); word F1 | 0.358 before, **0.933** after. 0.963 on the 54 cases that do not ask to keep a signature or "Sent from my iPhone", which D12b.M1.7 removes. | ≥0.95: met only without those two |
| B12 loop safety | 24 simulated hours against another of our bots, marked and bulk auto-responders, and responders with no headers (`workers/email/src/b12.bench.test.ts`) | at most 3 replies; before, a header-less responder got 3 an hour, all day. A person answering every 30 minutes is still answered. | ≤3 per thread: pass |

Ruling: a third answer within a minute of our reply, in one thread in a day, stops the bot waking for it (the mail is
still stored) — a machine that sends no auto-reply headers is otherwise answered forever — cost if wrong: a person who
answers three times in under a minute each gets no bot reply in that thread until the next day.
