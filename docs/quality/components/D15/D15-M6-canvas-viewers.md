# Component Record: D15.M6 Canvas and viewers

Spec source: `docs/specs/naelao-master-spec.md` §D15 (D15.M6, lines 5842-5846). Leaves: M6.1 canvas layout manifests (5843), M6.2 FileViewer (5844-5845), M6.3 stub viewports (5846).

```yaml
id: D15.M6
catalog: []
owner-domain: D15 Workspace, files, artifacts and publishing
contract:
  - D15.M6.1 canvas layout manifests validated by schema tests for every layout (spec 5843)
  - D15.M6.2 FileViewer renders large CSV in first 1,000 rows ≤ 1.5 s; SVG with script sanitized (spec 5844-5845)
  - D15.M6.3 viewports with no implementation hidden from the picker until built (Ruling R-D15-3) (spec 5846)
callers:
  - shell CanvasContainer.tsx, MicroAppCanvas.tsx (spec 5741)
stores:
  - none named in spec for M6
tests: []
cost-classes: [T0, T2]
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
  - M6.1: T0 schema tests for every layout (spec 5843). Not run.
  - M6.2: T2 20 MB CSV first 1,000 rows ≤ 1.5 s (proposed); SVG with script sanitized (spec 5845). Not run.
  - M6.3: Ruling R-D15-3 hide stub viewports; no test named (spec 5846). Not run.
- Extreme scenarios and expected outcomes: mobile owner opens canvas over 3G, first render ≤ 3 s (proposed) (spec 5877).
- User-visible staging acceptance (if applicable): none named beyond the 3G target.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations: `packages/agent-sdk/src/canvas-runtime.ts` and `FileViewer.tsx` (spec says tested, spec 5844) exist per grep. Spec-reported stub viewports: `VirtualDesktopGuiCanvas.tsx`, `ContainerTerminalCanvas.tsx`, `DomainCanvases.tsx` are 8 to 17 lines (spec 5741). Not re-verified here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| CSV first render, 20 MB | not measured | ≤ 1.5 s (proposed) | — | T2 (spec 5845) |
| Mobile canvas first render over 3G | not measured | ≤ 3 s (proposed) | — | T2 (spec 5877) |

## Defects and rulings

- Open defects: spec-reported stub viewports (spec 5741).
- Rulings, rationale, and cost if wrong: Ruling R-D15-3 (spec 5846).
- Resume conditions for blockers: none named in spec for M6.

## Competitors and claims

- Competitors read and comparison result: none recorded. Bolt.new diff view and v0 forks are named (spec 5860-5861).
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
