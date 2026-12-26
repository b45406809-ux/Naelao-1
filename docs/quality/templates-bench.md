# Template, skill and extension benchmarks (master spec D17, NSB-1..4)

| Set | What it measures | Status |
|---|---|---|
| NSB-1 skill triggering | read precision and recall | not run: needs live model calls and a 30-skill task set |
| NSB-2 template time to first success | minutes, clicks, errors per reference template | not run |
| NSB-3 conformance | install and activate success for published listings | **run, 2026-12-27** (limits below) |
| NSB-4 marketplace search | nDCG@10 | not run: needs the listing search of D17 item 3 |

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
