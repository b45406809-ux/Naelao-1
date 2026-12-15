id: D08.M3.c              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Synthesized command names are bounded identifiers; source is at most 16 KiB by UTF-8 bytes and exports async `run(args,ctx)`. Imports/eval/Function and unsafe credential/network patterns are refused. Capability declarations are bounded to 64 allowlisted names and rechecked when source loads.
callers: `VirtualCliDispatcher.registerSynthesized` → `validateSynthesized` / `synthesizedCapabilities`; `code-exec` revalidates stored source on every load and runs in Tier 2.
stores: Machine `/.avos/bin/<name>.ts` source, separate from project deliverables.
tests: `virtual-cli.test.ts`, `virtual-posix.test.ts`, `code-mode.test.ts` — source byte ceiling including multibyte Unicode, ABI/name validation, invalid/duplicate/oversized capabilities, unsafe eval/import patterns and Tier 2 dispatch with explicit capabilities.
cost classes used: T0 local Vitest
metrics: source >16 KiB rejected; capability count >64 or unallowlisted declaration rejected; invalid schema dispatches = 0.
defects: fixed source limit measured UTF-16 code units instead of UTF-8 bytes, allowing multibyte commands to exceed the 16 KiB spec limit.
rulings: count UTF-8 bytes at persistence/load validation; permit omitted capability header as an empty authority set — cost if wrong: a capability-free legacy command remains valid, but any attempted RPC still has no grant.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: no separate parser added; retained current schema and capability validator, corrected byte accounting.
status: open — local schema/capability tests pass; host persistence/eviction, isolate integration and staging command use remain.
