# Component Record: D15.M2 Agent-facing file ops

Spec source: `docs/specs/naelao-master-spec.md` §D15 (D15.M2, lines 5794-5802). Leaves: M2.1 path normalization (5795-5797), M2.2 r2Workspace ops (5798-5799), M2.3 worker file boundary (5800-5801), M2.4 task publication (5802).

```yaml
id: D15.M2
catalog: []
owner-domain: D15 Workspace, files, artifacts and publishing
contract:
  - D15.M2.1 normalizeWorkspacePath and isWorkspaceFileAllowed reject or normalize traversal, NUL, long paths, NFC/NFD duplicates, .avos/ writes (spec 5795-5797)
  - D15.M2.2 Read/Write/Edit/Glob/Grep ops; Edit with non-unique old string errors; Grep bounded ≤ 2 s over 10k files (spec 5798-5799)
  - D15.M2.3 worker scoped to reports/ cannot read secrets/ (spec 5800-5801)
  - D15.M2.4 a completed task publishes once (spec 5802)
callers:
  - workspaceFileScope in code-exec (spec 5801)
stores:
  - legacy R2 CAS and coordinator layers, dual-read (spec 5737)
tests: []
cost-classes: [T0]
metrics: []
defects: []
rulings: []
competitors-read: []
claims: []
optimizations-tried: []
status: partial
```

## Contract and acceptance

- Contract clauses and their test/evidence references:
  - M2.1: T0 `../`, `%2e%2e/`, NUL, `\\`, 4,097-char path, NFC vs NFD `é`, `.avos/` writes → rejected or normalized (spec 5796-5797). Not run.
  - M2.2: T0 Edit non-unique old string → error; Grep 10k files ≤ 2 s proposed (spec 5799). Not run.
  - M2.3: T0 python in isolate `open('../secrets/x')` → denied (spec 5801). Not run.
  - M2.4: T0 completed task publishes once (spec 5802). Not run.
- Extreme scenarios and expected outcomes: Arabic, emoji and ZWJ filename round-trips NFC (spec 5874).
- User-visible staging acceptance (if applicable): none named.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `r2-workspace.ts` is referenced in many files (grep). Spec lists `prebuilt/r2-workspace.ts`, `file-manager.ts`, `workspace-paths.ts` (spec 5737). Not re-verified here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Traversal bypasses | not measured | 0 | — | T0 (spec 5796) |
| Grep time over 10k files | not measured | ≤ 2 s (proposed) | — | T0 (spec 5799) |

## Defects and rulings

- Open defects: none filed in this record.
- Rulings, rationale, and cost if wrong: none recorded.
- Resume conditions for blockers: none named in spec for M2.

## Competitors and claims

- Competitors read and comparison result: none recorded.
- Claims ledger IDs and supporting evidence: none recorded.

## Optimization history

| Hypothesis | Measurement | Decision |
|---|---|---|
| none recorded | none recorded | none recorded |

## Closure

- Zero open S0/S1 defects: not evaluated.
- S2/S3 disposition: not evaluated.
- Contract clauses pinned by tests: none recorded.
- Extreme scenarios run: none recorded.
- Metrics target met or plateau recorded: no.
- Competitor comparison recorded: no.
- Staging-live evidence for user-visible behavior: none recorded.
- Commit: none.
- Closed date: none (open).
