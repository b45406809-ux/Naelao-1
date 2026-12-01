# Overnight swarm plan: five journeys to "done" on staging

Owner request (2026-12-01): restore staging, run browser walkthrough sessions that find bugs and sessions that fix
them, and push to production only when the journeys below pass. **Production deploys still need the owner's explicit OK.**

## Target

- Shell: https://naelao-shell-staging.pages.dev
- API: https://naelao-router-staging.crzzphillip.workers.dev (`/health/dependencies` must report `ok`)
- Deploys: every push to `Mcbt5s-Backup-2` runs `.github/workflows/deploy.yml` (staging). Never dispatch production.
- Test model: GLM 5.3 Flash only (`openrouter/z-ai/glm-5.3-flash`, cheapest provider). Keep prompts tiny.

## Finish line: five journeys

Each journey passes when a fresh account completes it in the browser at 1280px and 390px with no console errors,
no stuck spinner over 60 s, and the expected result visible after a page reload.

| ID | Journey | Pass condition |
|----|---------|----------------|
| J1 | Sign up and sign in | New email signs up, lands in the app, signs out, signs back in. |
| J2 | Create a Space and a Project | Space and Project appear in lists after reload; Project has its bot. |
| J3 | Chat with the Project bot | Message gets a streamed answer; thread is listed in the Project's sessions after reload. |
| J4 | Delegate to a worker | Ask the bot to delegate a small task (e.g. "count files in /"). Worker runs Bash without approval by default, and the worker's answer appears in the planner's reply. |
| J5 | Group chat across projects | Create a group with 2 projects on the Bots page; a message gets answers from both bots; the group thread shows in both projects' session lists. |

Known open issue going in: J4 worker output is not relayed to the planner (spill file unreadable by planner Read;
answer field not found). See `docs/research/naelao-planner-roles-and-worker-roster.md`.

## Roles

Two finder/fixer pairs plus one lead. Pairs own disjoint journeys and files.

| Session | Role | Journeys | May edit |
|---------|------|----------|----------|
| Lead | Reviews every fix, commits, pushes, watches deploys | all | everything; sole pusher |
| Finder A | Browser walkthrough, files bugs | J1, J2, J3 | `docs/quality/` bug files only |
| Fixer A | Fixes A's bugs | J1, J2, J3 | `apps/shell/src/app/(auth)/**`, spaces/projects pages, `workers/auth`, `workers/spaces` |
| Finder B | Browser walkthrough, files bugs | J4, J5 | `docs/quality/` bug files only |
| Fixer B | Fixes B's bugs | J4, J5 | `workers/agents`, `apps/shell` chat, bots and approvals components |

A fix that needs a file outside its owner's set goes to the lead.

## Loop

1. Finder runs the journey with Playwright against staging, saves screenshots, and files one bug per failure in
   `docs/quality/overnight-bugs.md`: journey, step, expected, actual, screenshot path, console/network error.
2. Fixer picks the oldest open bug in its journeys, writes a failing test first where possible, fixes it, runs the
   affected worker's `tsc` and vitest, and hands the patch to the lead.
3. Lead reviews, commits one fix per commit, pushes to `Mcbt5s-Backup-2`, waits for the staging deploy to go green.
4. Finder re-runs the journey and marks the bug `fixed` or `reopened`.

## Limits

- Spend cap: stop live model calls after the owner-set budget (default $10 OpenRouter for the night).
- Stop a bug after 3 failed fix attempts; mark it `needs-owner` with the evidence.
- No migrations by hand, no production, no secrets in commits or bug files.

## Morning scorecard

Lead writes at the top of `docs/quality/overnight-bugs.md`: journeys passing (x/5 at both widths), bugs found,
fixed, reopened, `needs-owner` list, and spend. Production push happens only after 5/5 and the owner's OK.
