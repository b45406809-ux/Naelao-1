id: D08.M2.g              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: yq supports bounded YAML/JSON/TOML reads, stdin conversion and in-place edits. tar, zip and unzip preserve archive bytes, round-trip workspace files and refuse traversal, absolute paths, corrupt archives and excessive entry counts.
callers: `createYqCommand`, `createTarCommand`, `createZipCommand`, `createUnzipCommand` registered by `executeJustBash`.
stores: Workspace R2 through staged file callbacks; archive bytes retain binary format.
tests: `just-bash-shell.test.ts`, `shell-extras/yq.test.ts`, `shell-extras/archive.test.ts` — integrated conversions and in-place edit; gzip/tar and ZIP round trips; binary magic bytes; traversal, absolute path, corrupt archive, replacement policy and >10,000-entry rejection.
cost classes used: T0 local Vitest
metrics: archive traversal escapes = 0; accepted entries above 10,000 = 0; yq conversion fixtures pass; D08-B1 Just-Bash corpus 300/300 after Info-ZIP -Z1 name listing support; legacy virtual-posix 67/300 (tracked in D-055).
defects: D-054 fixed locally; D-055 open for legacy differential gap.
rulings: retain the archive entry cap of 10,000 and fail archive extraction on any unsafe member — cost if wrong: valid very large archives require explicit splitting.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: kept archive operations in Tier 1 with binary-preserving workspace adapter; no container dependency.
status: open — local archive/yq behavior and 300-case Just-Bash corpus covered; staging parity, legacy-shell parity, and competitor comparison remain.
