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
