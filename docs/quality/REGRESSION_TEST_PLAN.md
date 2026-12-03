# Regression test plan

| ID | Scenario | Expected result | Suggested layer |
|---|---|---|---|
| RQ-01 | Create two product-end-user accounts under one product, each with a private session | Enforce the explicitly chosen quota scope; one user's messages remain inaccessible to the other | Billing integration + authorization E2E |
| RQ-02 | Display settled usage and active token reservations | Meter labels settled usage vs reserved capacity, or otherwise matches admission availability | Billing unit/integration + UI E2E |
| RQ-03 | Active holds plus estimated request exceed daily cap | Refusal occurs before provider inference; error is durable and understandable | Billing unit + agent integration + browser E2E |
| RQ-04 | Held reservation expires/releases | Admission capacity returns and meter updates | Billing integration |
| RQ-05 | New chat session creation transiently fails, then safely retries | Clear retry action; no duplicate session/thread; user prompt is preserved | Spaces worker integration + browser E2E |
| RQ-06 | Reload after failed or quota-denied run | Last-run failure and actionable reason are visible if persistence is the desired contract | Agent/UI E2E |
| RQ-07 | Trivial chat and arithmetic | Direct answer, no unnecessary worker/tool calls, exact correctness | Live GLM browser benchmark |
| RQ-08 | Ambiguous multi-action request | Planner asks a clarifying question before acting; no external action occurs | Live GLM browser benchmark |
| RQ-09 | Create file then read it back | File content exactly matches request and survives reload | Live GLM browser benchmark + workspace E2E |
| RQ-10 | Record streaming timeline under both enabled SSE and plan-disabled polling | Timestamp run submission, first partial text in DOM, each rendered growth, and terminal status; prove partial text appears before completion and compare cadence/latency between SSE and 1,500ms polling fallback | Playwright timestamped DOM E2E with fixed GLM 5.3 Flash; no second model variant |

| RQ-11 | Node script imports a sibling CommonJS workspace module and runs tests in isolate/fallback | Relative module resolves, assertions run once, workspace files sync without host access | Agents runtime unit + workspace integration + staging E2E |
| RQ-12 | Coder worker hits deterministic sync/module failure | At most one recovery, no duplicate dispatch, parent returns useful failure within budget | Planner/worker integration + live benchmark |
| RQ-13 | Completed response updates plan usage while Stats is open | Settled/reserved meter refreshes with a clear label; after reload it matches API | Shell component test + browser E2E |

These are specifications only; no application test suite was changed during this checkpoint.

| RQ-14 | Workflow draft contains malformed arguments or mock output | Specific inline validation appears and is associated with field; actions disabled without network side effects; correcting input restores preview | Workflow component test + browser E2E |
| RQ-15 | Product login, signup, forgot-password, and WhatsApp auth field usability enhancement | Computed field names remain non-empty; if persistent labels are added, they remain associated and visible after typing on mobile and desktop | Shell component accessibility test + browser E2E |
| RQ-16 | Settings `GET /data-ops` and storage measurements | GET changes no persistent rows; explicit/scheduled measurement path is bounded and idempotent; failed reads leave no partial state | SpaceDO unit/integration + staging read-only API E2E |
| RQ-17 | Space Bot auto-approved-action editor label enhancement | Computed name remains non-empty; if a persistent label is added, verify association and visible context after typing; Add stays disabled while empty; test submits no policy change | Shell component accessibility test + browser E2E |
