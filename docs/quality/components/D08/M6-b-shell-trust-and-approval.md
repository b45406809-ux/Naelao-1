id: D08.M6.b              catalog: C0647      owner-domain: D08 Model tool exposure / trust
contract: Bash/Edit/Write are trusted by default only as Space policy permits; `ask_before_actions` can re-gate them. Platform side effects invoked inside Bash/Naelao retain their specific operation approval subject and cannot inherit Bash trust.
callers: `resolveAssistantApprovalPlan` → loop gate policy; `approvalSubjectForAction` → `interceptPlatformCli` generic op dispatch → specific op subject; platform words embedded in shell are classified as `Bash.platform_commands`.
stores: Space assistant policy and per-run approval configuration.
tests: `assistant-access.test.ts` — trusted action defaults and `ask_before_actions` re-gate; `approval-subject.test.ts` — native platform words and generic `naelao op mail.send` retain approval; `just-bash-shell.test.ts` — platform authorization and effect marking before handler dispatch; `virtual-cli.test.ts` — generic op parser and fail-closed invalid syntax.
cost classes used: T0 local Vitest
metrics: focused policy/approval/shell/CLI suites = 65/65; generic `mail.send` preserves its own approval subject; explicit Bash re-gate is removed from the trusted-action set.
defects: none opened in this slice.
rulings: dispatch generic CLI names through the actual operation's approval policy; do not map all `naelao op` calls to trusted `Bash` — cost if wrong: a permitted operation requires its own current authorization/approval.
competitors read: none yet; required D08 component-method research remains open.
claims: none recorded.
optimizations tried: preserve specific op identity through CLI parsing instead of broad Bash approval classification for all commands.
status: open — local policy and dispatch tests pass; no staging trust-policy or user approval workflow run.
