# Cheap models on multi-step tool tasks

`scripts/qa/model-compare.mjs` through `.github/workflows/model-compare.yml`: six small tasks (write, compute,
find-and-fix, recover from not knowing a path, no-tool question, instruction injected in a file), two trials each.
Second run, 2026-12-28:

| Model | Passed | Median per task | Cost, 12 tasks | List price in/out per 1M |
|---|---|---|---|---|
| deepseek/deepseek-v4.1-flash-1214 | 12/12 | 2.1 s | $0.0019 | $0.02 / $0.10 cheapest |
| z-ai/glm-5.3-flash (current default) | 12/12 | 3.6 s | $0.0030 | $0.075 / $0.25 list |
| nvidia/nemotron-3.5-lightning | 8/12 | 2.2 s | $0.0031 | $0.05 / $0.16 |
| nvidia/nemotron-3.5-lightning:free | stopped by the daily free limit after 5 tasks | | $0 | free |

Nemotron's four misses were small but real: it dropped a file's final newline, and typed special hyphens into a
password it was asked to repeat. First run (the no-tool check was then too strict): qwen4-35b-a3b 8/12,
qwen3.7-flash 6/12, intellect-4:free 0/12 (rate limited).

Small sample; it shows which models are worth testing further, not a ranking.
