# Naelao staging: first live Cloudflare Container smoke

**Status: first live attempt unverified.** [Deploy #810](https://github.com/b45406809-ux/Naelao-1/actions/runs/48550709009)
shipped the signed-in staging-only smoke control. The [read-only post-run check](https://github.com/b45406809-ux/Naelao-1/actions/runs/48553230015)
found generation 1 in `recovery_required`, one settled compute credit, and no
outstanding holds. Neither native command output nor provider shutdown was verified.
The first attempt is preserved; do not re-dispatch it.

The runner/DO integration regression exposed a deterministic bug: `/prewarm`
and `/exec` reused the supplied command execution ID. The DO correctly rejects a
second payload bound to the same ID. The fix allocates independent IDs for prewarm
and lockfile rehydration, and preserves the host command ID for command receipts
and reconciliation. The old staging response did not retain the failure phase:
the collision is confirmed in code and tests, not established as the only live
failure. Reconcile the first allocation and require a fresh scoped receipt
before declaring the live check complete.

## Admission

Use an isolated staging QA Bot, the owner-authorized product entry point and
approved staging credentials. Before invoking it, verify the exact deployed
Worker revision, Bot scope, effective native-tool permission, one available
capacity slot, and confirmed staging compute headroom for the full reservation
window. The current runtime reserves up to six minutes before startup; the
command deadline below does not cap the total allocation cost. Collect the
authoritative holds and limits for the intended payer without creating a charge
or uploading a credential. If the required amount, headroom, dispatch
authority or teardown path cannot be verified, do not start. No production
credentials, plan changes, new resources, or inference are needed for this
probe.

Use a model-free, authenticated one-shot script entry point that passes the
normal Bot grants and billing gate. The repository has an internal direct-script
path behind existing workflow authority. Do not call it directly with a minted
operator token or expose a new unauthenticated start endpoint. The existing QA
workspace was open in the browser, but no suitable one-shot native fixture or
budget evidence was verified there.

## Test and closeout

1. Record the cold/no-allocation state and pre-run holds for the fixture. Do not
   reuse a Bot whose computer or workflow is serving unrelated work.
2. On that fixture, run the fixed command below with a ten-second command
   timeout, no network access and no external writes. Plain `printf` alone
   deliberately runs in the virtual shell and is not a live Container test.

   ```sh
   bash -c 'printf %s naelao-container-smoke-v1'
   ```

3. Require exit code 0 and exact stdout `naelao-container-smoke-v1`. Correlate
   the run/execution ID with actual Tier 6 dispatch, provider
   `cloudflare_container`, the scoped Cloudflare allocation, and the usage
   reservation. A label alone does not count. If the outcome is unknown, find
   the original receipt before retrying.
4. Replay only with the same execution identity through its documented
   idempotency surface. Require the original result, no second allocation, and
   no additional reservation. If the staged entry point cannot replay the
   identity, keep replay open separately. A fresh workflow invocation is not a
   replay.
5. Stop only the fixture allocation through its existing lifecycle path, or
   follow its configured expiry and verify the actual stopped state. Record
   settled measured usage and no outstanding hold for that reservation. Check
   teardown on failure too; an unconfirmed stop or settlement is not a pass.

Record the staging revision and exact run link, redacted correlated receipt
references, elapsed start/command times, stop confirmation and measured usage.
This first pass would cover native command execution only. Browser-only no-wake,
desktop, R2 persistence and concurrency remain separate phase gates.

Local preflight: `code-exec-container-smoke.test.ts` checks virtual vs native
dispatch and denial at the lower execution ceiling with a mock runner; it does
not contact Cloudflare.

## Staging preflight update (2026-12-10)

The synthetic QA Bot's execution ceiling was changed from Tier 5 to Tier 6
and verified after a signed-in reload. Its 100-credit daily Bot cap was
unchanged; that display is not the runtime ledger or proof of provider
capacity. The standard-1 tariff in the pinned code calculates about
8.51 internal credits/hour, so a six-minute base reservation rounds up to
one internal credit at that profile. This is a code-derived estimate, not
verified headroom, an account quota, or a Cloudflare invoice. Check the
effective profile and authoritative payer holds before testing.

The signed-in Workflows form creates model-driven goals and Rehearse skips
execution. Neither is an admissible model-free native test entry point.
Resume when the existing authenticated direct-script workflow can invoke the
fixed fixture with verified capacity and compute headroom. Keep this live
gate open while continuing independent W1 checks under §12.1.

## Second attempt: independent receipts (2026-12-10)

The first live diagnostic saw the provider stopped and no live compute hold, but
its prewarm receipt was indeterminate. It does not prove that startup finished
or that the original command ran. Keep its receipt unchanged.

A model-free regression then showed that an ordinary main runtime whose failed
start was stopped and settled would reuse the settled Billing reservation on
the next attempt (409). An independently confirmed stop and matching local
settlement now allow a new reservation and generation; pending reservations and
lost acknowledgements retain the existing identity. These are local findings.

The same fixed staging fixture has a single new run ID, separate from the
original, and exposes a startup result, exact marker/exit-code match, and a
read-only check for the command receipt, provider stop and compute hold.
Only launch after current budget and admission checks. Never launch again on
a browser timeout or missing response. No claim of live passage yet.
