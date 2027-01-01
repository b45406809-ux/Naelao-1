# Building an extension

An extension adds screens, data tables, workflows and chat channels to one Project. A business template is built from
these. A tested example is in [`packages/sdk/examples/support-desk`](../../packages/sdk/examples/support-desk).

## A package

A folder with `manifest.json` and the files it names.

| Part (`kind`) | What it is | Manifest capability it needs |
|---|---|---|
| `gadget` | SQL tables kept for the Project (`schemaSql`) | `extension.project_canvas` |
| `canvas` | One HTML screen | `extension.project_canvas` |
| `canvas` with `gadgetReads` | A screen that reads tables | also `extension.gadget.read`, on the screen and the manifest |
| `canvas` with `gadgetWrites` | A screen that saves rows | also `extension.gadget.write`, on the screen and the manifest |
| `gadget` with `businessActions` | Approved stock actions | `extension.gadget.business_action` |
| `workflow` | A script with `export async function execute(step, ctx)` | `extension.workflow` |
| `workflow` with `schedule` | Also runs on a timer | `extension.workflow.schedule` |
| `channel` | Replies on a chat provider | `channel.invoke` |
| `widgetSubscriptions` | A widget fed by events | `events.subscribe` |

`capabilityRequirements` lists exactly what the parts need, no more and no less.

## Check, test, sign

Build the packages once (`pnpm -r --filter './packages/*' build`), then:

```sh
node packages/sdk/bin/naelao-extension.mjs keygen publisher-key.json   # once; keep it private
node packages/sdk/bin/naelao-extension.mjs check my-extension
node packages/sdk/bin/naelao-extension.mjs pack my-extension --key publisher-key.json --out install.json
```

`check` applies the host's own install rules. It does not compile your code or look at your plan.

Test a workflow without an account:

```ts
import { runWorkflowOffline } from "@naelao/sdk";
const run = await runWorkflowOffline({ manifest, workflowId: "chase", execute,
  tables: { desk: { tickets: [{ id: 1, title: "Refund", status: "open", hours_open: 30 }] } },
  tools: { "notify.owner": () => "sent" } });
// run.result, run.calls, run.tables
```

It enforces `toolNames` and `gadgetActions`. It does not model plan limits, approvals, or what real tools answer.
`ctx.group` and `ctx.resources` are not supported offline.

## Install

1. Once per Space, as an owner or admin: `POST /v1/spaces/:spaceId/extension-publishers` with
   `{"publisher_id": "pub_yourname", "public_key_b64url": "<printed by keygen>"}`.
2. `POST /v1/spaces/:spaceId/projects/:projectId/extensions` with the contents of `install.json`.

A refusal has an `error_code` and, where we can tell what to change, a `hint`.

## Let a bot build it

A bot with the `extension.draft` tool can write the package for its own project. That only saves a draft. An owner or
admin opens Discover, then the bot's add-ons, reads what it will be able to access and taps Add. The host then checks
it, signs it with a key made for that one install and installs it as publisher `pub_self`. It is never shared with or
sold to another customer. A first install only; to change one, remove it and add the new draft. The host switches this
on with `EXTENSION_DRAFTS_ENABLED`.

## Writing workflows

- A workflow may only call the tools in its `toolNames`. Table operations also need a `gadgetActions` grant on a
  `project_member` worker role.
- Each call takes a step key. The same key returns the first answer, so use a new key per distinct call.
- Table calls answer with a JSON-RPC envelope: rows are in `answer.result.structuredContent`.
- `ctx.tools.call` answers `{ ok, output }`. `ctx.search.web` answers the output itself.
- Calls that need approval are refused inside a workflow.

## Timed workflows

Add `"schedule": "0 * * * *"` (UTC cron, at most every 15 minutes) to a workflow. Installing creates an ordinary
schedule that counts against the plan, can be paused or deleted by the owner, and runs with no model unless the
workflow asks for one through a document tool. Nobody is there to approve, so it may only use its own tables,
`notify.owner`, `search` and document tools. It cannot send or reach connected accounts. The host switches this on with
`EXTENSION_TIMERS_ENABLED`.

## Writing screens

A screen is sandboxed and asks the app by `postMessage`. To read a declared table, send
`{ type: "naelao.extension.gadget.read", id, gadgetId, table, operation: "list" }` and wait for
`naelao.extension.rpc.result` with the same `id`. Rows are in `result.result.structuredContent`.

To save, send `{ type: "naelao.extension.gadget.write", id, gadgetId, table, operation, recordId?, record? }`, where
`operation` is `insert`, `update` or `delete` and is listed in the screen's `gadgetWrites`. Only the extension's own
tables can be reached, viewers cannot save, and each plan caps how much one extension may store (free 10 MB, growth
50 MB, business 100 MB; draft numbers). The host switches saving on with `EXTENSION_SCREEN_WRITES_ENABLED`.

## Not possible yet

Connecting Gmail, calendar or accounting apps at install, saving records from a customer chat, and public forms.
