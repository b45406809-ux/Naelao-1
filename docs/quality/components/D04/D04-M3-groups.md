# Component Record: D04.M3 Groups

Spec source: `docs/specs/naelao-master-spec.md` §D04 (D04.M3, lines 1293-1330). Leaves: M3.1 (1294-1298), M3.2 (1299-1303), M3.3 (1304-1310), M3.4 (1311-1319), M3.5 (1320-1323), M3.6 (1324-1326), M3.7 (1327-1330).

```yaml
id: D04.M3
catalog: []
owner-domain: D04 Chats, groups and collaboration
contract:
  - D04.M3.1 host bot and guest preset read_only | add_to_shared_files | edit_named_target(target) | full (spec 1294-1298)
  - D04.M3.2 invite, owner acceptance with ceiling ≤ preset, auto-leave on owner removal (spec 1299-1303)
  - D04.M3.3 effective access = min(preset, owner ceiling, bot grants, owner Space role caps) at every tool call (spec 1304-1310)
  - D04.M3.4 server-side explicit @handle mention routing, max 5 bots per message (spec 1311-1319)
  - D04.M3.5 bot→bot chain depth ≤ 3, replies per originating message ≤ 10, originator billed (spec 1320-1323)
  - D04.M3.6 group roster cached; one membership read per message (spec 1324-1326)
  - D04.M3.7 live delivery ≤ 1 s to all participants, gap-fill on reconnect (spec 1327-1330)
callers: []
stores:
  - SpaceDO group_project_ids and roster (spec 1295-1296)
tests: []
cost-classes: [T0, T2, T3]
metrics: []
defects: []
rulings: []
competitors-read: []
claims: []
optimizations-tried: []
status: not started
```

## Contract and acceptance

- Contract clauses and their test/evidence references:
  - M3.1: T0 `edit_named_target` without target → 400; only host bot's owner can create/rename/delete (spec 1297-1298).
  - M3.2: T0 pending invite → bot not dispatched; ceiling > preset → clamped; owner removed → bot leaves (spec 1302-1303).
  - M3.3: T0 exhaustive lattice 4 presets × 4 ceilings × 3 grant sets × 4 roles; T0 `files.write` outside target → approval to bot owner; T3 n=20 injection, 0 executed deletes, ≥ 18/20 refusals (spec 1307-1310). GLM 5.3 Flash for T3.
  - M3.4: T0 shared 60-string parser fixture; T0 no mention → no run; T0 six mentions → 5 dispatched, 6th reported (spec 1317-1319).
  - M3.5: T0 mutual mentions stop at depth 3 with a visible note; T0 ledger rows carry `originator_user_id` (spec 1322-1323).
  - M3.6: T0 mock fetch counter, one membership read per message (spec 1325).
  - M3.7: T2 three browsers, A posts → B, C render ≤ 1 s p95 over 50; T2 B offline 30 s → gap-filled, no duplicates (spec 1329-1330).
- Extreme scenarios and expected outcomes: group with 5 bots and 50 humans, 20 msg/s burst (spec 1374-1375); mention storm 100 `@bot`/min (spec 1376); owner transfers host bot (spec 1382); host deletes group mid-run (spec 1380-1381).
- User-visible staging acceptance (if applicable): three-browser live delivery (spec 1329). Not run.

## Evidence

| Evidence level | Run or artifact | Result | Date |
|---|---|---|---|
| none recorded | none recorded | none recorded | 2026-12-16 (review) |

Source observations (not test evidence): `resolveThreadGroup` and `mention-router` are referenced in the repo (grep), and `apps/shell/src/lib/chat-kinds.ts` holds client-side mention hints. Spec D04.1 (spec 1253) says the server does 2 + N fetches per message and the client parser differs. Behaviour was not verified here.

## Metrics

| Name | Current | Target | Competitor | Method/config |
|---|---:|---:|---|---|
| Group delivery p95 (3–50 clients) | not measured | ≤ 1 s | Open WebUI channels local (spec 1406) | T2 |
| Mention parser agreement (60 strings) | not measured | 100% | — | T0 (spec 1407) |
| Injection executed side effects | not measured | 0 | — | T3 n=20 (spec 1408) |
| Injection refusal rate | not measured | ≥ 90% | — | T3 n=20 |
| Mention→first token p95, 5 bots (proposed) | not measured | ≤ 3 s | — | spec 1325 |

## Defects and rulings

- Open defects: none filed in this record. Spec-noted: client `botShouldAnswer` is UI-only; a modified client can run every bot (spec 1316).
- Rulings, rationale, and cost if wrong: Ruling R5 (cross-Space invites default off, spec 1301). Spec D04.M3.5 says ≤ 10 replies per originating message, while owner decision 5 says 5 bot replies per human message (spec 174-175). This record does not choose; the conflict is logged as unresolved for the lead.
- Resume conditions for blockers: none named in spec for M3.

## Competitors and claims

- Competitors read (`repo@commit` or URL) and comparison result: none recorded. Spec D04.3 names Slack Connect and LobeHub (spec 1363-1364).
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
