# Quality registers

Seed registers are transcribed from `docs/research/naelao-quality-and-competitive-parity-spec.md`. Validate with `node infra/scripts/quality-validate.mjs`.

`defects.jsonl` is one defect per line. `journeys.json` defines the shared role, plan, viewport matrix and acceptance cases. `capabilities.json` records the seed parity inventory. Validation confirms schema shape and stable unique IDs. Evidence labels are `mock`, `local`, `staging-live`, and `production-live`.
