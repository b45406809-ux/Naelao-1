id: D08.M2.i              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Tier 1 curl exists only with guarded egress. Egress permits HTTP(S), validates each destination with SSRF checks, and handles redirects hop-by-hop; private, loopback, encoded numeric loopback, IPv6 loopback and unsupported schemes are refused before fetch.
callers: `createCurlNetwork` manual-redirect adapter and `code-exec.shellEgress` guarded fetch.
stores: External HTTP requests only; platform effect is marked before egress dispatch.
tests: `shell-extras/curl-network.test.ts` and `just-bash-shell.test.ts` — GET/POST, redirect chain through egress, egress denial, no-egress static fallback, and private/encoded loopback variants blocked before global fetch.
cost classes used: T0 local Vitest
metrics: blocked private-target fetch calls = 0; redirect hops checked by egress = every hop in fixture.
defects: none opened in this slice.
rulings: keep DNS/IP and redirect validation in Naelao's `checkSsrf` gate because the browser Just-Bash entry lacks DNS pinning — cost if wrong: unsafe DNS/redirect targets would reach network fetch.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: exported the guarded egress helper for isolated deterministic tests without network calls.
status: open — local egress gate tests pass; live public fetch, DNS rebinding and staging redirects remain.
