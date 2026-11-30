# Naelao implementation instructions

## Current task

The owner-reported Space settings recovery is implemented and pushed at `d451c59c`: proposal router paths are covered, errored Spaces can be retried by the owner/admin from the exact durable provisioning intent, and the dashboard explains/retries setup. Focused tests pass (Spaces 4/4; router 116/116); Spaces/router/Shell typechecks pass. `wrangler whoami` reports that this workspace is not authenticated. Next, after Wrangler authentication, separate deployment authorization for this recovery change, and an available staging Space/session, deploy and verify the retry flow and Settings. Then resume STT live acceptance: production was authorized for STT, but the runbook requires an authenticated staging transcription and matching `stt_seconds` row first; this workspace also lacks Wrangler authentication and an existing staging session/Space ID. Keep this pointer and `CLAUDE.md` in sync (`cp AGENTS.md CLAUDE.md`).

Dictation (mic) 2026-11-30: OpenRouter STT is live in staging and production. Default `openai/whisper-large-v3-turbo`, one automatic retry on `qwen/qwen3-asr-0.6b` for 5xx/timeout (not 4xx), per-plan STT lists and hour/day/week caps, template `stt.defaultModel`. Live staging check passed (3.5 s clip transcribed exactly, `stt_seconds` usage recorded); production verified only by 401 route wiring and the prod `OPENROUTER_API_KEY` secret, no live clip. Unused old router route `/api/voice/transcribe` can be removed. See docs/research/openrouter-model-catalog-2026-11.md sections 6-7.

## Start or resume

When the user says **start** or **continue** in this repo, run the implementation queue on
`origin/Mcbt5s-Backup-2`. Use one session, one plan and one task at a time. Begin with the first
concrete action in the queue. A status summary, verified checkpoint or push is an intermediate
result. Keep working through ready tasks until the queue is complete, the user redirects the
session, or a specific blocker leaves no ready work.

## Checkout and recovery

1. Find the Naelao checkout. Check its remote, branch, working tree and local-only commits.
   Fetch `origin/Mcbt5s-Backup-2` before choosing work. In a fresh environment, start from
   that fetched commit. If the current checkout contains other work, use a separate worktree
   or clone and preserve the existing files and commits.
2. Read the [implementation queue](docs/operations/implementation-queue.md) from the recovered
   checkout. Follow its active task and latest checkpoint, then read only the relevant plan,
   ledger entries and source. If the pointer below is stale or absent, the queue decides what
   to resume or promote. Compare saved evidence with the code before repeating any step.
3. In an existing checkout, recover useful local work before restarting it from the remote.
   After an interruption during a push, fetch and check whether the remote already contains
   the commit. If the environment is still starting or reconnecting, wait for readiness and
   resume from the checkout when it returns.

## Save progress inside each task

- Break the active task into small slices that can be checked on their own. Commit and push
  each coherent slice as soon as its relevant checks pass, even while the task is still open.
  Include the work and a brief handoff that states what passed, what remains, and the exact
  next action. Keep the task checkbox open until its acceptance criteria are met.
- Fetch before pushing, then verify the remote contains the checkpoint commit. If a push
  fails, preserve the local commit, check the remote and retry safely. Treat the latest
  confirmed remote commit as the recovery point for a fresh environment.
- When a task is verified, check it off and point this file at the next ready task in the
  same plan. When that plan has no ready work, advance to the next plan. Record blockers
  and their resume conditions in the queue. Before declaring that nothing is ready, apply
  the queue's [readiness review](docs/operations/implementation-queue.md#before-stopping-for-blockers)
  to all unfinished plans. Include the queue and pointer transition in the checkpoint,
  then continue. Remove the Current task section only after that review finds no ready work.
- Keep checkpoint detail in the queue and linked ledgers. Reuse existing requirement IDs
  and code for overlaps. Verify reachable callers and distinguish mock, local and live
  evidence.

## Test model

Every test or live check that calls an LLM uses GLM 5.3 Flash through OpenRouter on the cheapest
provider: model id `z-ai/glm-5.3-flash` (stored in Naelao as `openrouter/z-ai/glm-5.3-flash`; not
`-flashx`, `:batch` or `z-ai/glm-5.3`) with request body `provider: { sort: "price",
require_parameters: true }` (`OPENROUTER_CHEAPEST_PROVIDER_ROUTING` in billing-core). It is also the
free plan's default model. Keep test prompts tiny. Do not use another model for tests unless the
test is specifically about that model.

## Repository rules

- Read nested AGENTS.md files before editing their paths. Use the pinned Node and pnpm versions
  from the repo and a frozen lockfile. Preserve existing work and untracked files.
- Fetch and safely integrate `origin/Mcbt5s-Backup-2` before each authorized checkpoint push.
  Use `git push origin HEAD:refs/heads/Mcbt5s-Backup-2` once the fetched tip is an ancestor
  of the intended commit.
  Preserve both sides of any divergence. Avoid force pushes, resets and cleaning away work.
- Production deployment, rollout enablement, paid purchases, destructive remote migrations
  and external messages require separate authorization. Keep rollout gates disabled until
  accepted. Protect credentials and report unverified provider behavior, prices and live results
  as such.
- Preserve identity, tenant and project boundaries, revocable grants, billing admission and
  checked workspace publication. The [Tier 6 design](docs/research/single-project-tier-6-runtime-plan.md)
  permits one Naelao-managed Cloudflare allocation per Project across branches and tools.
  Agent37 through AgentPort and tunnel computers are explicit tools with separate filesystems
  and authorized transfers. Preserve tunnel consent and legacy runtime erasure.
- Only WorkspaceCoordinatorDO checked publication advances canonical state. Restore and upstream
  sync target staging. Default to `checked_handoff` and require runtime evidence for any requested
  `live_single_writer` mode. Preserve AgentPort independence, guest isolation, version and
  generation fences, and approved retention. Record external operations before dispatch and
  reconcile uncertain outcomes before retrying.
