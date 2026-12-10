id: D08.M5.b              catalog: C0647      owner-domain: D08 External computers / Agent37
contract: Keep Agent37 control-plane and instance credentials separate, pin allocation to an approved template/region/resource policy, derive execution host from validated provider identity, use stable operation/execution names, and stage/publish files only through checked Workspace Coordinator handoff.
callers: Sandboxes `createAgent37Provider` → `Agent37Provider` allocate/start/sleep/inspect/invoke/file operations; `invokeWithWorkspace` → exact committed snapshot → staged changes → checked publish; route-level timeout recovery calls the same stable provider execution name.
stores: provider credentials are caller supplied and not persisted/logged by adapter; durable allocation/execution receipts remain encrypted in D1; provider workspace is a temporary copy.
tests: `providers/agent37.test.ts` — credential plane separation, validated instance host, stable operation names, shell argument quoting, output bounds and file transfer/workspace handoff; `agent37-workspace-client.test.ts` — checked handoff; `agent37-connection-verification.test.ts` and `agent37-admission.test.ts` — separate credential verification, approved template, region/resource and consent gates.
cost classes used: T0 local Vitest; provider behavior simulated by fetch fixtures
metrics: provider/admission/workspace suites = 26/26; invalid or stale allocation reaches workspace/provider dispatch = 0 in covered fixtures; failed/truncated/ambiguous execution publishes = 0.
defects: none opened in this slice.
rulings: preserve separate control and instance keys and never accept provider-returned arbitrary URLs; accept only the documented validated instance id and derive its execution endpoint — cost if wrong: provider host redirection could expose execution credentials.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: read-only credential verification and stable operation metadata support reconciliation without duplicate create.
status: open — local contract/admission fixtures and typecheck pass; approved disposable live Agent37 create/start/exec/artifact/cleanup, retained-disk budget and verified deletion/provider usage remain unverified pending an admitted staging binding, verified free allowance and spend ceiling.

## Phase 2: retained BYO start-route admission (2026-12-10)

Local, synthetic HTTP handler evidence: eight cases pin malformed or conflicting proposed
connection IDs, unreconciled allocation states (intent, unknown, error), an active allocation
requiring recovery, and a sleeping allocation with unverified execution credentials. Each
asserts no journal entry, D1 write, batch, or provider dispatch. The modeled computer and
allocation state stay unchanged. Sandboxes suite: 141 tests across 19 files; typecheck passed.
The inventory has 34 declarations and 35 concrete method/path pairs because start and sleep share one declaration. This is eight branch cases
on one route, not complete inventory coverage or a staging-live claim. No runtime code,
production settings, or Cloudflare managed computer routing changed. No provider was called.

### Start/sleep completion and uncertain response

Local, synthetic HTTP: the start of a sleeping allocation and sleep of an active allocation
each produce one provider transition and one inspection in a mocked transport. The same
request then returns the saved completed receipt with no second dispatch or database write.
When inspection does not confirm sleep, both responses are 202, the allocation stays
unchanged, and the computer remains in recovery-required. No retry is sent to the provider.
Sandboxes: 145/145 tests across 19 files; typecheck and diff check pass. No runtime change,
live provider, or staging deployment was needed to verify these cases.

### Start/sleep guarded transition checkpoint

2026-12-10, W1/D08.8 item 7, parent `c8ce9519`. T0 local route evidence:
six cases cover start and sleep when another operation owns the computer,
the transition journal is unavailable, or the durable claim is lost.
Each returns its exact 409 code, sends zero provider requests, and leaves
the existing allocation untouched. The test does not claim to prove D1
storage durability. Sandboxes: 151/151 across 19 files; typecheck and diff
check passed. This is a test-only follow-up for customer-owned compatibility,
not a provider selection for managed computers.

Remains: full 35-route acceptance and staging-live evidence. Next: check
known provider refusal and reconciliation for both transitions before claiming
the start/sleep branches closed. No new runtime change or live spend.
