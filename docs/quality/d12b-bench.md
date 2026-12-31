# D12b email benchmarks

## B10, B11, B12 (2026-12-28)

| Bench | What ran | Result | Target |
|---|---|---|---|
| B10 threading | 300 synthetic chains, 1,183 messages, interleaved; replies keep In-Reply-To, References, both or a trimmed list (`workers/email/src/inbound.test.ts`, `B10_CHAINS=300`). Enron: see below. | 1,183 of 1,183 in the right thread | pass |
| B11 new-content extraction | Talon's 56 plain-text cases (`scripts/bench/talon-cases.py`, `workers/email/src/b11.bench.test.ts`); word F1 | 0.358 before, **0.933** after. 0.963 on the 54 cases that do not ask to keep a signature or "Sent from my iPhone", which D12b.M1.7 removes. | ≥0.95: met only without those two |
| B12 loop safety | 24 simulated hours against another of our bots, marked and bulk auto-responders, and responders with no headers (`workers/email/src/b12.bench.test.ts`) | at most 3 replies; before, a header-less responder got 3 an hour, all day. A person answering every 30 minutes is still answered. | ≤3 per thread: pass |

Enron (2026-12-30): the public corpus (CMU, `enron_mail_20150507`) was checked on the first 31,313 messages of it:
none has `In-Reply-To`, 2 have `References`, 6,563 subjects start with "Re:". It does not record which message answers
which, so it cannot score thread placement without a guess of our own as the answer key. B10 rests on the synthetic
chains.

Ruling: a third answer within a minute of our reply, in one thread in a day, stops the bot waking for it (the mail is
still stored) — a machine that sends no auto-reply headers is otherwise answered forever — cost if wrong: a person who
answers three times in under a minute each gets no bot reply in that thread until the next day.

## B13 placement, first run (2026-12-31)

One short text email from a staging assistant mailbox (`@naelao.com`) to each of 8 addresses the owner gave, after the
reply-address fix (`20db8c4`): 8 of 8 accepted, and the owner reports **none in spam**. All 8 are Gmail. The benchmark
asks for 10 inboxes across Gmail, Outlook and Yahoo, so D12b.8.7 is not complete: Outlook and Yahoo are untested.

2026-12-31 08:49 UTC: the same test email went once to 1 Yahoo address the owner gave. Staging accepted the send
(1 of 1) and the owner reports it landed in the inbox. Outlook is untested, so D12b.8.7 stays partial.
