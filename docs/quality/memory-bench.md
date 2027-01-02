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

### Larger labelled set, 2026-12-27

100 hand-written messages through the product's own gate, prompt and parser (`scripts/fact-extraction-bench.mjs`),
GLM 5.3 Flash, $0.004 for all runs. Half state something lasting; half are questions, tasks, guesses, quoted text,
passwords, card numbers or an attempt to plant a fact.

| Set | Stated facts saved | Saved facts that were right |
|---|---|---|
| First 60 messages, before | 27 of 35 | 31 of 33 |
| First 60 messages, after | 35 of 35 | 43 of 44 |
| 40 fresh messages, written after the change, run once | **20 of 20** | **23 of 23** |

All 8 misses before were messages in Spanish, Swahili, French, German, Portuguese, Tagalog and Polish: a word check
meant for English skipped them before the model saw them. The model now judges any message that is not English.
The wrong saves came from text the person quoted; the prompt now says quoted text is someone else's words.
No password, key or card number was saved.

A staging chat the same day still missed "Mhasibu wangu anaitwa Zawadi Mrema. Jibu OK tu.": the language check took
"OK" for English. Its word list now holds only words that other languages do not share; both sets were run again
afterwards: 55 of 55 facts saved, none needless (65 saved).

Limits: short, hand-written messages with one clear statement each; the same author wrote the messages and labels.

## Chat summary keeps decisions (D05.8.14), 2026-12-27

Synthetic 300-message chats with ten decisions each among small talk, through the product's own prompt, client and
model (`conversation-summary.bench.test.ts`). Spec bar: at least 90% of planted decisions still in the summary.

| Case | Before | After |
|---|---|---|
| Finished chat summarized in batches of 80 | 13 of 30 (12 of 17 replies empty) | **200 of 200** (20 chats) |
| Live chat, summary kept up as messages arrive | 5 of 10 (one chat; run stopped at its budget) | **49 of 50** (5 chats) |

Two faults. The reply limit was 600 tokens and the model thinks inside that limit, so most replies had no text and
the summary was not updated; it is now 4,000. And once a chat outgrew the visible window, every turn rewrote the whole
summary, which wore details away; now a pass also covers the older two thirds of the visible window, so the next one
is about 20 messages later: about 14 calls for a 300-message chat instead of about 135. No message is ever in neither
the window nor the summary once a pass has run. The turn does not wait for a pass (`auto-compaction.test.ts`).

Limits: synthetic English chats with short messages; a decision counts as kept when its key name or number is there.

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

## NMB-4 with the real decision model (D05.8.9), 2026-12-27

`tests/unit/memory-bench/nmb4-meaning.bench.test.ts`: the same year of 492 facts through the Space store, the recall
client a chat turn uses and `typesafe/jev-1.16`. Three sets of 12 questions about the planted facts, and 12 that
nothing answers. About $0.015 a run.

| Questions | First run | After |
|---|---|---|
| Tuned on earlier | 11 of 12 | 12 of 12 |
| Second set (word matching was never tuned on it) | 4 of 12 | 9 of 12 |
| Third set, written after the change, run once | 7 of 12 (after the first change only) | **12 of 12** |
| Wrong facts returned for these | 0 | 0 |
| Facts returned for the 12 unanswerable questions | not run | **0** |

33 of 36 answerable questions, 0.92 (target 0.90). Two changes: the pick was only offered the 200 newest facts, so
an older one with no word in common could not be chosen (it now gets up to 1,000, in parallel calls of 200, about
$0.00013 each, only when word matching finds nothing); and plain requests ("I need the accountant's name") now
count as asking. The three misses are bare phrases such as "market stall location".

Cut-off of the pick, over the 34 questions that reached it (22 answerable):

| Cut-off | 0 to 0.9 | 0.95 | 0.99 |
|---|---|---|---|
| Precision | 1.00 | 1.00 | 1.00 |
| Recall of the pick step | 0.86 | 0.82 | 0.77 |

The cut-off stays at 0.5. Limits: one synthetic year, English, one author for facts and questions.

## NMB-1 LoCoMo, retrieval only, 2026-12-27

`workers/spaces/src/do/nmb1-locomo-retrieval.bench.test.ts` (set `LOCOMO_PATH`; the dataset is CC BY-NC 4.0 and is
not in this repo). 10 conversations, 1,536 questions with known evidence, through the real chat search. No model,
no spend. Recall is the share of evidence messages returned.

| Chat search | recall@5 | recall@10 | single fact @10 |
|---|---|---|---|
| As found | 0.467 | 0.549 | 0.635 |
| Leaving out words that only ask | 0.524 | 0.606 | 0.694 |
| And letting a match count half for the messages beside it (now in use) | 0.573 | **0.672** | 0.800 |

**Target 0.85 is not met.** Each step helped conversations 1-5 and 6-10 alike (0.689 and 0.656 now), so it is not
fitted to one half; the weight 0.5 was the best of 0, 0.2, 0.35 and 0.5 on all ten, so it is lightly tuned.
Questions needing several messages stay weak. Closing the gap needs meaning-based search over messages.
The mem0 comparison was not run. The answering half is below.

## NMB-2 LongMemEval-S, retrieval only, 2026-12-27

`workers/spaces/src/do/nmb2-longmemeval-retrieval.bench.test.ts` (set `LONGMEMEVAL_PATH`; cleaned release, MIT, not in
this repo). 470 questions, each over its own history of about 50 chats; the 30 questions about things never said are
left out. Same chat search as above, with nothing tuned on this set. No model, no spend.

| Question type | n | right chats in top 5 | right chats in top 10 | right messages in top 10 |
|---|---|---|---|---|
| All | 470 | 0.799 | **0.895** | 0.764 |
| One chat, said by the person | 64 | 1.000 | 1.000 | 0.984 |
| One chat, said by the assistant | 56 | 1.000 | 1.000 | 0.929 |
| Changed facts | 72 | 0.896 | 0.979 | 0.891 |
| Time | 127 | 0.700 | 0.838 | 0.711 |
| Several chats | 121 | 0.688 | 0.832 | 0.591 |
| Preferences | 30 | 0.633 | 0.767 | 0.606 |

This is not the spec's accuracy target, which needs a model to answer: see below.

## NMB-1 and NMB-2, answers, 2026-12-27

`scripts/memory-qa-bench.mjs`: GLM 5.3 Flash answers from what the chat search above returned, then GLM 5.3 Flash
judges the answer against the dataset's. Cost $0.038 for three runs. One run each.

| Set | Questions | Right | Target |
|---|---|---|---|
| LoCoMo | 200 | **0.640** | |
| LongMemEval-S, first run | 99 | 0.545 | 0.70 |
| LongMemEval-S, after the excerpt change (now in use) | 99 | **0.616** | 0.70 |

**The overall target is not met.** LongMemEval by type, first run then now:

| Type | n | First | Now | Target |
|---|---|---|---|---|
| One chat, said by the person | 13 | 12 | 13 | |
| One chat, said by the assistant | 11 | 5 | 10 | |
| Changed facts | 14 | 11 | 11 | 0.85 (0.786 now) |
| Never said (should decline) | 6 | 5 | 5 | 0.85 (0.833 now) |
| Time | 25 | 13 | 13 | |
| Several chats | 24 | 6 | 7 | |
| Preferences | 6 | 2 | 2 | |

The excerpt change: search used to return the first 600 characters of a message, which cut the answer out of long
replies. It now returns the 1,000 characters holding the most of the words asked for.

Limits:
- The excerpt change was made after reading the first run and measured on the same 99 questions, so 0.616 is not an
  untouched-set result. LoCoMo was not rerun after it.
- The groups are small (6 to 25), and one run does not show run-to-run variation.
- The same model answers and judges, and nobody checked the judge by hand. These figures are not comparable with
  published ones that use a stronger model.
- This tests chat search plus one answer. The live bot can also search again and use saved facts.

## NMB-5 embedding model for documents, 2026-12-27

`scripts/multilingual-embedding-bench.mjs 200`: XQuAD (google/xquad, CC BY-SA 4.0), the same 240 paragraphs in each
language, 106 to 196 questions per language. Finding the right paragraph by meaning alone, nDCG@10. Cost $0.013.

| Language | bge-large-en (was in use) | bge-m3 (now in use) | multilingual-e5-large |
|---|---|---|---|
| English | 0.968 | 0.989 | 0.991 |
| Spanish | 0.899 | 0.979 | 0.988 |
| German | 0.877 | 0.983 | 0.978 |
| Vietnamese | 0.719 | 0.976 | 0.984 |
| Russian | 0.686 | 0.970 | 0.969 |
| Turkish | 0.674 | 0.978 | 0.984 |
| Chinese | 0.484 | 0.962 | 0.963 |
| Hindi | 0.159 | 0.972 | 0.973 |
| Thai | 0.157 | 0.978 | 0.980 |
| Arabic | 0.100 | 0.968 | 0.984 |
| Mean, not English | **0.528** | **0.974** | 0.978 |

All three cost $0.01 per million tokens and give 1,024 numbers per text. `bge-m3` was chosen over e5, which is
0.004 ahead, because it reads 8,194 tokens instead of 512 and needs no special prefix on texts and questions.

Limits:
- 240 paragraphs is a small, easy collection, so these scores are higher than a large library would give. The gap
  between models is the finding, not the level.
- Paragraphs were cut to 400 characters to fit the old model's limit in every language.
- The spec names SciFact, FiQA and MIRACL; those were not run. XQuAD was used because it has the same texts in all
  languages.
- The product also searches by words, which already helped in these languages, so users saw less than the full gap.
- Bot memory still uses the English `bge-base-en-v1.5` in a 768-number index. It was not measured here.

## Search by meaning beside word search (D05.M4.5), built 2027-01-01, off by default

`workers/spaces/src/do/message-meaning.ts`, on only with `CHAT_MEANING_SEARCH="true"` on the spaces worker, for runs
that may send text out (a key, not air-gapped), and not in EU-jurisdiction workers. It covers search across chats
(`conversation.search`, scope `bot`), not the search inside the current chat. The word ranking and a `bge-m3`
ranking are merged by rank (k = 20, equal weight, tuned on half of each set). Hosts must keep nothing and train on
nothing (`zdr`, `data_collection: deny`). A message is embedded when a search first reaches it (newest 5,000 per
search, at most 512 new ones at a time), kept as 1 KB beside it, and dropped by trigger when it is deleted or
rewritten. Encrypted chats are skipped. Any failure leaves the word search.

Offline, untuned half, before it was built (float vectors, model only for embeddings):

| Right messages returned | Word search | With meaning |
|---|---|---|
| LongMemEval top 10 (247 q) | 0.753 | 0.863 |
| LongMemEval top 5 | 0.587 | 0.724 |
| LoCoMo top 10 (776 q, conversations 6-10) | 0.656 | 0.704 |
| LoCoMo top 5 | 0.564 | 0.601 |

### What it costs (estimate)

Rates: `bge-m3` $0.01 per million tokens (OpenRouter); Durable Object SQLite $0.20 per GB-month, $1.00 per million
rows written, $0.001 per million rows read
([Cloudflare pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), read 2027-01-01).
Assumed: 200 tokens a message, every new message in a searched chat, and about 15,000 rows read a search.

Per 1,000 messages: about $0.002 to embed, $0.001 to write and $0.0002 a month to keep. Existing chats are embedded
only when searched: 10,000 messages about $0.03 once, 100,000 about $0.30.

| Plan | Assumed a month | Cost a month |
|---|---|---|
| Free | 300 messages, 50 searches | under $0.01 |
| Growth | 5,000 messages, 600 searches | about $0.03 |
| Business | 30,000 messages, 3,000 searches | about $0.20 after a year of stored chats |

Nothing is charged to the customer's credits (other embeddings are not charged either). No extra answer tokens:
the search returns the same number of results.

## Search by meaning as built, and DMR, 2027-01-01

LongMemEval, the held-out half (260 questions), answers from the product's `searchByMeaning` with the real embedding
host: **0.700** right against 0.604 for word search (42 gained, 17 lost; target 0.70). No message was left without an
embedding. GLM 5.3 Flash answers and judges, one run; nobody checked the judge by hand.

NMB-3 DMR (`nmb3-dmr.bench.test.ts`, every fifth of the 500 questions): word search 0.620, with meaning 0.630.
**Target 0.93 is not met.** The harness does not tell the model which speaker it is, which may cost points (not
checked), and published figures use other models and harnesses.

## Facts pulled from messages with ScaleDown Extract, 2027-01-01 (not adopted)

LoCoMo conversations 6-10 (776 questions, not tuned on), right messages returned. `scripts/bench/memory-facts.mjs`
pulled people, dates, events, preferences and facts from each of 3,122 messages; their text was indexed beside the
message's own.

| Arm | top 5 | top 10 |
|---|---|---|
| Word search | 0.564 | 0.656 |
| With meaning | 0.601 | 0.704 |
| With extracted facts | 0.576 | 0.658 |
| With facts and meaning | 0.610 | 0.700 |

Extract copies spans of the message, so it adds almost no new words. It cost about $0.014 per 1,000 messages (against
$0.002 to embed), took 19 s a call on average, failed 105 of 3,224 calls (44 of the first 100) and found nothing in a
third of messages.
