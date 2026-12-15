# Naelao staging QA plan

Updated: 2026-12-03. Target: `https://naelao-shell-staging.pages.dev`. The initial pass was discovery-only. The owner subsequently directed the lab to make narrow fixes and checkpoint commits; NQA-009 and NQA-011 now have local implementation slices. Production, tracked deployment secrets, and database state remain untouched. Live verification is gated on staging recovery.

## Boundaries

- Staging only; use the single test account and Space created for this run.
- Live model: `openrouter/z-ai/glm-5.3-flash` only.
- Stop model calls when the app refuses them for plan quota. Do not raise limits, change database values, or switch accounts to evade the cap.
- No verification email, outbound communication, payment, destructive action, or real customer data.
- Keep credentials and Playwright storage state in mode-0600 files outside the repository.

## Approach

1. Inspect repository instructions and the QA checkpoint before testing.
2. Use the real signup, Space creation, and chat UI in Chromium with Playwright.
3. Capture non-GET request statuses, thread/session/run IDs, visible output, run traces, usage, console/page errors, and screenshots where available.
4. Verify persisted messages using the authenticated session messages endpoint and reload the UI.
5. Classify a result as passed, failed, intermittent, blocked, or untested; do not treat code presence as proof.
6. Inspect code for root cause after a live failure, without changing it.

## Coverage plan

The existing `benchmarks/suite.jsonl` has 26 tasks. Start with simple direct chat and arithmetic, then ambiguity/AskUser, workspace file operations, code execution, web research, generative UI, multi-turn context, worker delegation, approval, and error recovery. Nine inference runs covered T01–T09: seven passed, T05 partial and T09 failed; T10 is paused with 64,480 daily tokens remaining. Continue from `QA_PROGRESS.md`; use the same account and wait for natural quota reset before another model-backed case.

## Tooling

- Chromium and the preinstalled Playwright package; no browser install.
- No `pnpm install`: the root `node_modules` tree is absent and the worker Vitest shim points into a missing `node_modules/.pnpm` package. The workspace filesystem is full; the user explicitly directed this lab to skip dependency installation.
- Evidence JSON is in `benchmarks/results-2026-12-02-resumed.jsonl`; test credentials and storage state are under `/dev/shm/naelao-qa-lab/` and are not repository artifacts.
