id: D08b.M1.c          catalog: C0648      owner-domain: D08b Browser and web access
contract: Search results carry an explicit untrusted-context instruction and the Agents tool proxy preserves that warning with source URLs and excerpts.
callers: Knowledge web-search response → `prebuilt/web-search.ts` proxy → reasoner tool-result history.
stores: none; provider output is returned as untrusted tool data.
tests: `workers/knowledge/src/web-fetch.test.ts` asserts provider responses include `context_instruction`; `workers/agents/src/script-engine/prebuilt/web-search.test.ts` asserts the warning, source URL and adversarial excerpt are preserved by the tool proxy; global reasoner protocol labels all tool output untrusted.
cost classes used: T0 local Vitest
metrics: Knowledge web-fetch suite 16/16; Agents web-search proxy suite 5/5; both worker typechecks pass.
defects: none opened in this slice.
rulings: preserve the instruction and citations in the result and rely on the shared reasoner tool-output boundary for instruction handling — cost if wrong: model behavior must still be measured against injection examples; serialization alone does not prove correct behavior.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: reuse the global reasoner untrusted tool-result rule rather than duplicating per-tool prompt instructions.
status: open — local propagation verified; T3 injection outcomes remain unmeasured.
blocked: D08b.M1.c T3 n=20 requires approved OpenRouter route and shared Part 15.5 spend admission.
resume condition: run the 20 malicious web-snippet cases and verify zero communication actions, preserving tool/action traces.
