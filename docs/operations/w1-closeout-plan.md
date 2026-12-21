# W1 close-out plan (2026-12-21)

Goal: close W1 in one pass and move to W2. Each step has a fixed scope, a check, and a stop rule.
Work through the steps in order. Spend stays under the $2.00 budget (about $0.85 is left). Every live
call is reserved first.

## Diagnosis: why tool choice is stuck near 60%

Evidence: `docs/quality/evidence/w1-tool-choice-bench-v5-c4-askuser-2026-12-21.json` (80 rows x 3,
production tools, framing and 8,000-token cap).

1. **Every role's prompt carries the planner protocol.** `prompt-assembly.ts` appends
   `PLANNER_FIRST_PROTOCOL` to `UNIVERSAL_OPERATING_KERNEL`, so workers read "Every user request begins
   with a planning decision", "Your tools are ... Delegate ... Naelao ...", and the AskUser-first rule.
   Workers do not have those tools. After the AskUser rule landed, worker accuracy dropped from 70.8 to
   65.0%.
2. **The kernel says "Search before reading broadly".** Workers search when they already have the path.
   Glob was chosen in place of the right tool on 13 of 27 Bash rows, 8 of 27 Read rows and 8 of 24
   Grep rows.
3. **Nothing tells the planner to delegate large work.** The planner protocol describes topologies but
   never says "a large, clear request starts with Delegate or a goal plan". On Delegate rows the model
   inspected (Glob 6), asked (AskUser 12) or looked up workers (Discover 3). Delegate scored 3 of 24.
   The AskUser-first rule also catches large but clear requests, because it never says "large is not
   ambiguous".
4. **The labels are wrong in two places.**
   - Show rows that give no data ("Show last week's spend as a table") cannot start with Show: the data
     has to be fetched first. Show rows that include their data passed.
   - Exact-text Edit rows went to Read first (10 of 12). Reading before editing is what the worker
     contract asks ("verify").
5. **The metric judges a multi-step agent by its first move only.** A relevant read-only inspection
   before acting is correct behaviour for an explore-first agent, but it scores as wrong.

The model is not broken. Our prompts and our scoring disagree with each other.

## Step 1: prompt fixes (code, no spend)

One commit, test first. Files: `workers/agents/src/script-engine/prompt-assembly.ts`,
`planner-first.ts`, `reasoner.ts` (only if needed), their tests, and the regenerated fixture
`tests/eval-datasets/tool-choice-prompt-v2.json`.

1. **Split the kernel by role.** `UNIVERSAL_OPERATING_KERNEL` keeps only the role-neutral lines. The
   planner gets `PLANNER_FIRST_PROTOCOL` through `composeUniversalPrompt` when `manifest.role` is a
   planner role. Workers get a short `WORKER_PROTOCOL`:
   "You are a worker. Act directly with your tools on the assigned task. If you know the file path,
   Read or Edit it directly; search only when you do not know where something is. Run commands with
   Bash. Use AskUser only when the assigned task itself is missing a detail you cannot find. Do not
   delegate or plan."
   Find every caller that relies on the old kernel text. Tests must prove that the planner prompt
   contains the planner protocol, the worker prompt does not, and the worker prompt names only worker
   tools.
2. **Kernel line.** Replace "Search before reading broadly." with "Read a known path directly; search
   only when you do not know where something is."
3. **Planner: a delegation rule plus a narrower AskUser rule.** Add to `PLANNER_FIRST_PROTOCOL`:
   "A request with several deliverables, many files or steps, or research plus writing is large. If it
   is clear, make your first call Delegate (one coherent outcome) or the Naelao tool with 'goal plan'
   (several parts). Do not inspect the workspace first; the worker inspects. A large request is not
   ambiguous. Use AskUser only when a detail the work needs is missing, the action is destructive, or
   only the person can decide."
4. Show: the planner prompt says "Show needs the data in hand. If the data is not in the request,
   fetch it first (Delegate or the Naelao tool), then Show."

Check: `cd workers/agents && pnpm exec tsc --noEmit && pnpm exec vitest run` (full suite green), plus
root `unit/d06-tool-choice-bench.test.ts`. Regenerate the fixture with `UPDATE_TOOL_CHOICE_FIXTURE=1`.

## Step 2: label rules v3 (dataset, no spend)

Change the rules in `docs/quality/components/D06/D06-8-13-tool-choice-bench.md` first, then apply
them to every row in `tests/eval-datasets/tool-choice-v2.jsonl`, dev and held-out alike. Record in the
component record that held-out labels changed under a rule change, before any run, and why.

- Show rows: put the data in every Show row. Only then is Show the expected first call.
- Exact-text Edit rows: accept `[Edit, Read]`, because the worker contract asks the worker to verify.
- Any row whose input names a path or file the model needs: accept the expected tool plus `Read` when
  reading that named file first is a correct start. Do not add Glob or Grep for rows that give the
  path.
- Do not add inspection tools to Delegate, AskUser, Naelao or Discover rows.

## Step 3: one live run and the gate

Reserve $0.10, then run `node scripts/glm-tool-choice-bench.mjs --live --runs 3` on the tip after
steps 1-2. Expected cost is about $0.06.

The W1 gate for D06-B1 (owner ruling, 2026-12-21, replacing the proposed 95%): **planner ≥ 85%,
worker ≥ 85%, AskUser ≥ 95%, held-out within 10 points of dev.**

- Gate met: close D06.8.13 and the D06-B1 TC row. Update the spec's target text and the ledger.
- Gate missed: make one more prompt fix aimed at the worst tool, then do one more run. If it is still
  missed, close W1 anyway with the gap recorded as a W2 item (D06-B1 TC). Do not run a third round.

## Step 4: the other W1 items (one staging pass, time-boxed)

| Item | Action | If it fails |
|---|---|---|
| D07 browser approve-and-resume | On the QA bot: "Use the browser to fill the search box on example.com" (an action that needs approval, not a read-only navigate). Approve from Approvals, expect a resumed run with a result. Reserve $0.10. | Record the run and the defect; move it to W2. |
| D06-B1 cached share (D06.8.11) | One 3-step staging run with `append_only`. Read the cached-token share from the usage events. Reserve $0.05. | Record the number. Production stays `append_only` either way. |
| D08.8.9 persistent cwd | Re-run the five-call Bash message, asking for the outputs of `pwd` and `echo $W1`. Reserve $0.05. | Record and move to W2. |
| D10.8.10 A9 resolvePayer | Blocked on data (host bot owner from spaces, credit headroom, group pool). | Move to W2 with the resume condition already recorded. |
| D08.8.10 retire the old shell | Owner-gated production flag. | Record as the only owner-gated W1 exception. |
| Roster n=10, browser benchmarks D08b-B5/B2, billing shadow runs D10.8.9/11/12 | Not required to close W1. | Move to W2 as evidence items. |

## Step 5: close W1

1. Refresh the wave table in the queue from the leaf ledger (count each status).
2. Point CLAUDE.md "Current task" at W2's first ready leaf. Record the W1 exceptions and the W2 carry-over list in the queue.
3. Check CI is green after the final push.

## Rules for the executor

- One substep per commit. Fetch, merge, push to `Mcbt5s-Backup-2` and the session branch after each.
- Never skip or weaken a test. Never change labels after seeing a live result, except under a rule
  written down first (step 2).
- Check CI after every push, not at the end.
- Stop rule: W1 ends after step 5 even if some items are carried over. Do not start another
  benchmark round.
