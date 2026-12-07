# Quality registers

Seed registers are transcribed from `docs/research/naelao-quality-and-competitive-parity-spec.md`. Validate with `node infra/scripts/quality-validate.mjs`.

`defects.jsonl` is one defect per line. `journeys.json` defines the shared role, plan, viewport matrix and acceptance cases. `capabilities.json` records the seed parity inventory. Validation confirms schema shape and stable unique IDs. Evidence labels are `mock`, `local`, `staging-live`, and `production-live`.

## Public memory fixtures

`scripts/qa/import-public-memory.mjs` converts a local LongMemEval cleaned JSON array into
timestamped thread messages and a separate answer-truth file. Its importer supports a truncated
array prefix so one example can be inspected without downloading the full 277 MB split. The
LongMemEval cleaned dataset card declares MIT; the generated `LICENSES.json` records its source,
license and import count. Treat downloaded input as untrusted and keep raw downloads outside the
repository. No model or product API is called during conversion.

Example:

```sh
node scripts/qa/import-public-memory.mjs \
  --input /path/to/longmemeval_s_cleaned.json \
  --limit 1 \
  --out-dir tests/fixtures/long-history/public/longmemeval-cleaned-1
```
