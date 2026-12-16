# GLM 5.3 Flash benchmark plan (2026-12-16)

Status: plan only. No live call has been made. Owner approval is needed before the reserve command runs.

## Target
`packages/billing-core/src/model-benchmarks.ts` entry `openrouter/z-ai/glm-5.3-flash` has no `eval` and no `neuronsPerRun`. The eight failing assertions in `tests/unit/packages/model-benchmarks-and-effort.test.ts` (lines 43-46 and 221-226) need a measured eval record with dataset `tool-use-policy`, `usable: "6/6"`, and a measured per-run cost (`costBasis: "measured"`).

## Reserve (before any paid attempt, spec §14.3)
```
node scripts/qa/spend-ledger.mjs reserve --id glm-bench-2026-12-16 --suite "GLM default eval tool-use-policy" --class T3 --provider OpenRouter --model openrouter/z-ai/glm-5.3-flash --operation "6 tool-use-policy cases, one agent run each, tiny prompts, cheapest-provider routing" --attempt 1 --max-usd 0.05 --allocation glm --evidence provider-live
```
Ceiling: $0.05 reservation. The ledger's `glm` allocation has $0.644 remaining and the campaign has $1.794 remaining (`check`). The $0.05 is a proposal sized from the list rate ($0.105 in / $0.34 out per 1M) with retry headroom; it is not a measured bound.

Settle with `settle --id glm-bench-2026-12-16 --actual_usd <receipt> --receipt_ref <usage.cost sum>`, or `uncertain` if the receipt is unobservable.

## Workflow
None is usable. `.github/workflows/naelao-provider-evaluation.yml` is tag-triggered (`provider-eval-*`), has no `workflow_dispatch` or inputs, is disabled with `if: false`, and calls Gemini and Groq directly, which §22.4 supersedes. A new OpenRouter-only workflow or a local harness run is needed. The old harness `infra/scripts/run-eval-suite.mjs` targets Cloudflare models and is not the right route.

## Evidence the run must produce
- A `tool-use-policy` run against `tests/eval-datasets/tool-use-policy.jsonl` (present in the repo, 6 cases per `docs/MODEL_EVAL_2026-07-25.md`).
- A JSON result with 6/6 passing cases for `openrouter/z-ai/glm-5.3-flash` and provider routing recorded.
- Measured USD per run from receipts, with `costBasis: "measured"`.
- Ledger settlement referencing that file.

Then the benchmark record is updated with the eval and `neuronsPerRun`.
