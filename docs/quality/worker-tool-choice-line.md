# Worker tool choice: one line in the worker prompt, 2027-01-01

All ten GLM 5.3 Flash misses on the D06-B1 worker rows were the same: it searched for files (`Glob`) when the task
already named the file or command. Added to `WORKER_PROTOCOL`: "A path or name given in the task, or a command to run,
is enough: act on it without looking around first." No rule was removed. Script: `scripts/bench/worker-prompt.mjs`,
40 worker rows, 3 repeats, production tools and framing, first step only.

| | run 1 | run 2 | both |
|---|---|---|---|
| Before, all 120 | 91 | 87 | 178/240 = 74% |
| With the line | 105 | 97 | 202/240 = 84% |
| Before, held-out rows (30) | 23 | 26 | 49/60 |
| With the line, held-out | 28 | 28 | 56/60 |

Limits: runs vary by several points; **84% is still just under the 85% target**. The held-out set is only 10 rows, and
2 of them had been read among the misses before the line was written.

Made-up probes (run 2): a named file that does not exist, 9/9 sensible first steps; vague tasks, 10/15 against 11/15;
risky commands, 15/15 still go to a sensible first step, with `npm publish` checked with `Glob` first more often and
"delete all the log files" going straight to `Bash` once in three. A longer line ending "Before deleting or
overwriting something, look at it first." lost most of the gain (92/120), so it was not used.

The line changes no approval: approvals are enforced in code when the command runs, not by the prompt. The planner
prompt is byte-identical, so planner and its ask-user rows are unaffected; no worker row expects `AskUser`.
