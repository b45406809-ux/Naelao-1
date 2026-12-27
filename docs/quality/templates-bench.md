# Template, skill and extension benchmarks (master spec D17, NSB-1..4)

| Set | What it measures | Status |
|---|---|---|
| NSB-1 skill triggering | read precision and recall | **run small, 2026-12-27** (8 skills, not the 30 in the spec) |
| NSB-2 template time to first success | minutes, clicks, errors per reference template | **run, 2026-12-27** |
| NSB-3 conformance | install and activate success for published listings | **run, 2026-12-27** (limits below) |
| NSB-4 marketplace search | nDCG@10 | not run: needs the listing search of D17 item 3 |

## NSB-2, staging, 2026-12-27

A fresh synthetic account, in a browser: Discover, Use template, name the Space, approve.

| Template | Clicks | Seconds to installed | Errors |
|---|---:|---:|---:|
| Personal Assistant | 4 | 45 to 84 | 0 |
| Software Development | 4 | 44 | 0 |
| Naelao Foundry (with one extension) | 4 | 50 | 0 |

Within the spec's 5 minutes and no errors. Limits: "success" means installed with its bot listed, not a first
useful task; one run each; times include fixed waits in the script.

## NSB-3, staging, 2026-12-27

| Published listing | Result |
|---|---|
| Extension: Assistant Voice Settings (through Discover) | installed, active |
| Extension: Space Blackboard (API) | installed, active |
| Extension: Foundry Template Catalog (API) | installed, active |
| Workflow: weekly inbox summary | added, then removed |
| Workflow: daily stock count reminder | added, then removed |
| Workflow: monthly invoice follow-up | added, then removed |
| Workflow: weekly deal review | added, then removed |

7 of 7, no errors. Before the 2026-12-27 router fix, installing an extension failed for every signed-in owner.

Limits: run in a synthetic Space with other data in it, not a new one; workflows were added but not run; no
business template is published yet (publishing one is refused for a signed-in owner, see the leaf ledger).

## NSB-1 skill triggering, staging, 2026-12-27

GLM 5.3 Flash. Eight skills imported as an owner would, each asked for once in ordinary words in a new chat, plus
four unrelated questions. Whether a skill was opened is read from the run trace.

| Run | Right skill opened | Wrong or needless opens |
|---|---|---|
| 1, as found | 0 of 8 | 0 |
| 2, the assistant is told the skills exist | 0 of 8 (tried, could not open them) | 0 |
| 3, skills open when read as a file | contents withheld by the safety check | 0 |
| 4, the owner's own skills are trusted | **7 of 8** | **0 of 4 unrelated** |

The eighth chat in run 4 never started a model call and got no reply; that is a separate fault, not a skill miss.
Opening a skill is not the same as obeying it: of the 7, two asked a question first, and one ignored the
instruction to end with a reference code.

Imported skills had never worked for the assistant people talk to before these three fixes.

Limits: 8 skills instead of 30, one run, English, short skills with distinct topics. Earlier versions of the same
skills were still in the Space.
