id: D08b.M3.a          catalog: C0648      owner-domain: D08b Browser and web access
contract: Browser request scope is validated; its tenant must match the signed request tenant; the Browser DO name derives from the scope hash; unknown operations, missing auth, and >32 KiB bodies are refused before dispatch.
callers: Browser worker `/v1/browser/:operation` → `validateBrowserScope` → `browserSessionId` → BrowserSessionDO.
stores: none at route admission; session state is addressed only after admission.
tests: `workers/browser/src/index.test.ts` — exact hashed DO id and operation path; missing token 401, tenant mismatch 403, unknown operation 404, oversized request 413; no DO dispatch on refused inputs.
cost classes used: T0 local Vitest
metrics: browser route suite 5/5; Browser worker typecheck passes.
defects: none opened in this slice.
rulings: reject route/auth/scope/body failures before selecting a session — cost if wrong: valid callers must renew expired or mismatched host grants.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: reuse shared scope validator and derived browser-session hash.
status: open — local route contract verified; no staging worker or session runtime call.
