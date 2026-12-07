id: D08.M4.d              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Reuse dependencies within a compatible container image/session; any reusable installation must be pinned to an immutable artifact and isolated from canonical workspace state.
callers: `code.execute_python` → `isolated-runtime.execute` rejects install requests unless a pinned dependency artifact is available; Tier 6 Bash remains the explicit native environment path.
stores: Python isolate has no filesystem/network package install. No approved dependency bundle/cache registry or provenance contract is wired to the Tier 6 Project container.
tests: `prebuilt/code-exec-python.test.ts` — install_deps fails closed with `pinned_dependency_artifact_unavailable` and does not allocate native compute; `isolated-runtime` checks dependency count and blocks unsigned package resolution.
cost classes used: T0 local Vitest
metrics: install_deps without a pinned artifact dispatched = 0 in local fixture; test suite = 4/4.
defects: none opened in this slice.
rulings: do not restore per-call `pip install` or cache mutable packages in the Project filesystem; first define an approved immutable dependency artifact with provenance and a cache key covering artifact digest, image/runtime, architecture/ABI and policy — cost if wrong: cached package substitution or tenant cross-contamination.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: audited isolate and Tier 6 callers; no safe package cache can be keyed until an immutable artifact source exists.
status: blocked — original D08 test using `deps:["requests"]` cannot run under the current no-network isolate policy; resume when approved pinned dependency artifacts and compatible container-cache ownership are available, then prove two invocations reuse the exact artifact without publishing cache files into canonical workspace.
