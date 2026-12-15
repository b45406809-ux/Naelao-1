id: D08.M2.c              catalog: C0647      owner-domain: D08 Tools / shell / code execution
contract: Workspace paths remain below the current project workspace after normalization; traversal, machine namespace, cross-project absolute paths and NUL are rejected. Backslashes normalize to `/`; URL-encoded traversal remains a literal safe filename; long, emoji and bidi names normalize without crossing the namespace.
callers: `normalizeWorkspacePath`, `assertWorkspaceFileAllowed`, `StagedWorkspaceFs` callbacks, and code-exec R2 path guards.
stores: Project workspace R2 keys only.
tests: `workers/agents/src/script-engine/just-bash-shell.test.ts` — traversal, cross-project absolute path, NUL, external absolute path, encoded traversal normalization, 4 KiB path, emoji, RTL override and backslash normalization.
cost classes used: T0 local Vitest
metrics: cross-project path escapes in adversarial cases = 0.
defects: none opened in this slice.
rulings: percent-encoded dots are not URL-decoded by the filesystem path normalizer and remain literal filename characters — cost if wrong: URL consumers must decode at their own boundary before calling filesystem APIs.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: reused the existing single normalization boundary; no parallel path parser introduced.
status: open — local adversarial path cases pass; fuzzing shared with analyzer and staging path parity remain.
