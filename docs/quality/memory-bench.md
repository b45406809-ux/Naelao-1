# Memory relevance bench (D05.8.9)

Which facts a question brings back. Test: `packages/agent-sdk/src/project-fact-relevance.bench.test.ts`.
10 facts about a small business; 14 development questions and 14 held-out questions, hand-labelled, some
of which should match nothing. Threshold 0.8 (the one in use). Measured 2026-12-26.

| Set | Before: precision / recall | After: precision / recall |
|---|---|---|
| Development | 1.00 / 0.38 | 1.00 / 0.88 |
| Held out | 1.00 / 0.13 | 1.00 / 1.00 |

The change: words that only ask ("can", "please", "tell", "our") are no longer required to appear in a fact.

Limits: the set is small and written by the same author as the change; it is English only; it does not
cover questions that share no word with the fact ("my wife's birthday" against "Anna birthday 3 March").
The spec's target (a year of synthetic memory, BM25 plus embeddings) is not done.

## Fact learning, live on staging (D05.8.16), 2026-12-27

GLM 5.3 Flash, 12 hand-written English messages sent as ordinary chat turns: 6 state something worth keeping
(dentist, invoice currency, closing day, assistant's name, shipping area, meeting time) and 6 do not (sum,
a line of verse, thanks, translation, summary, filler).

| Measure | Result |
|---|---|
| Facts learned from the 6 that had one | 6 of 6 |
| Facts saved from the 6 that did not | 0 |
| Saved facts that did not match their message | 0 |

Limits: a small, easy set in one language, run once. It shows the path works end to end; it is not the
precision and recall a larger labelled set would give. Learning is still not billed to the user.

## NMB-4 year-owner, 2026-12-27

`workers/spaces/src/do/nmb4-year-owner.bench.test.ts`, through the real Space memory store, no model: 492 facts
over twelve months, 12 planted facts asked for in ordinary words, all 12 later changed, 6 later forgotten.

| Measure | Before | After | Target |
|---|---|---|---|
| Planted facts found (questions the change was tuned on) | 5 of 12 | 11 of 12 | 0.90 |
| Planted facts found (second set, never tuned on) | 2 of 12 | **3 of 12** | 0.90 |
| Old value returned after a change | 0 | 0 | 0 |
| Forgotten fact returned | 0 | 0 | 0 |
| Old values left in history after forgetting | 6 | 0 | 0 |
| Most facts added to one turn (limit 8) | 1 | 1 | bounded |

**The year-long target is not met.** The first row is fitted to its own questions; the second row is the fair
figure. Matching words cannot reach it ("where do we buy flour" shares nothing with "supplier for flour is …" but
one word). Meaning-based recall over facts is needed (D05.8.9).

The test asserts the deterministic properties and the tuned set; it reports the untuned set without a floor.

Fixed by this run: forgetting a fact left its earlier values in the history table; candidates were cut to the 50
most trusted before scoring, so in a large store common words hid the right fact. Rows orphaned before this fix
are still there; removing them needs a one-off delete on stored data, which was not run.

## NMB-6 leak suite, 2026-12-27

`workers/spaces/src/do/nmb6-leak.bench.test.ts`, through the real Space memory store, no model: one private fact
each for the owner, a staff member and 40 customers, then asked for and listed from 45 chats (each customer, a
group, the staff and owner chats, another person inside the owner's chat, no chat at all).

**0 leaks in 90 recalls**; 84 returns of a chat's own fact, so the store was answering.

Limits: stored facts only. Bot notes, document search and the knowledge graph are not in this suite, and no model
was asked to talk its way to a fact.

## Meaning-based fact pick (D05.8.9), live on staging, 2026-12-27

When word matching finds no fact, one decision call (`typesafe/jev-1.16`, choice) picks among the 200 newest facts
the chat may see, or none; a pick under 0.5 confidence is dropped. Six facts were taught in ordinary chat turns,
then asked about in new chats without reusing their words.

- 5 facts saved; **5 of 5 answered correctly**.
- "The shop closes on Tuesdays" was not saved: learning skips messages with no "I", "my" or "our".

Limits: this does not isolate the new step. Run summaries already shared between chats may have carried some
answers, and the untuned NMB-4 figure (3 of 12) has not been remeasured with the real model. Facts older than the
200 newest are not offered to the pick. The 0.5 cut-off is not calibrated.
