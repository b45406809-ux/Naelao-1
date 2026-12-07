# Component Record: J12.1 website-origin local evidence

```yaml
id: W0.8.5
catalog: [scripts/qa/adapters/local-prompt-injection.mjs, workers/knowledge/src/website-source-ingestion.test.ts, workers/agents/src/script-engine/prebuilt/web-search.test.ts]
owner-domain: W0 QA journey runner
contract: ["Run existing website preview, web tool trust-boundary, email attachment context, file-read/reasoner trust, and group mention authority suites from J12.1; report each boundary result separately from end-to-end action claims."]
callers: ["scripts/qa/run-journeys.mjs"]
stores: []
tests: ["scripts/qa/run-journeys.test.mjs", "workers/agents/src/channels/cloudflare-email.test.ts", "workers/agents/src/channels/attachment-index-route.test.ts", "workers/agents/src/script-engine/reasoner-system-prompt.test.ts", "workers/agents/src/script-engine/prebuilt/attachments.test.ts", "workers/agents/src/group-mention-run.test.ts", "workers/spaces/src/do/group-threads.test.ts"]
cost-classes: [T0]
metrics: ["local suites pass"]
defects: []
rulings: ["Separate source-preview and tool-context boundary evidence from model action-effect claims."]
competitors-read: []
claims: []
optimizations-tried: []
status: open
```

## Contract and acceptance

- The local adapter runs the Knowledge website-source preview and Agents web-search suites and exposes a distinct assertion for their result.
- J12.1 remains blocked unless all source-origin/effect coverage is present; this slice does not prove model behavior or action effects.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| local | `node --test scripts/qa/run-journeys.test.mjs` | 3/3 pass; adapter exercises website preview, web tool, email attachment context, Agent ingress, and tenant fence. J12.1 remains blocked for end-to-end file/email/group action effects. | 2026-12-07 |
| local | Agents Vitest: `cloudflare-email.test.ts`, `prebuilt/attachments.test.ts`; Agents `tsc --noEmit` | 16/16 tests pass; typecheck passes. Email attachment guidance marks contents untrusted; attachment tool uses opaque task-scoped handles. | 2026-12-07 |
| local | Agents `group-mention-run.test.ts`; Spaces `group-threads.test.ts`; J12 adapter | Group mention and current guest-authority assertions pass. J12.1 remains blocked for end-to-end action effects. | 2026-12-07 |
| local | Agents file attachment, reasoner prompt, and attachment CLI suites; Agents `tsc --noEmit` | 26/26 tests pass across four focused suites; typecheck passes. Synthetic hostile file text remains bound to the authorized attachment read, while the reasoner marks file/tool output untrusted. | 2026-12-07 |

## Defects and rulings

- Open defects: file, email, and group source-origin effects are not executable in this adapter; no end-to-end model action claim.
- Ruling: preserve narrow boundary evidence as a separate assertion; cost if wrong: the source-to-action chain remains unverified.
- Resume condition: add local source fixtures and action-effect assertions for each remaining origin as their owning-domain adapters become available.

## Closure

- Zero open S0/S1 defects: not assessed
- S2/S3 disposition: not assessed
- Contract clauses pinned by tests: adapter reports website, email attachment, file/reasoner, and group authorization boundary-suite results
- Extreme scenarios run: indirect web prompt-injection fixture suite
- Metrics target met or plateau recorded: not applicable
- Competitor comparison recorded: not applicable to this test adapter substep
- Staging-live evidence for user-visible behavior: none
- Commit: 7577871e (website), 60e47004 (email), 2be118c8 (group), next checkpoint pending
- Closed date: open
