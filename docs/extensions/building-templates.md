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
| `channel` with `saves` | Also adds a row from a customer message | `extension.channel.save` |
| `gadget` with `forms` | A public form that adds a row | `extension.public.form` |
| `gadget` with `site` | A website where paying members get in | `extension.member.site` |
| `gadget` with `memberPages` | Lessons, a chat, a list or requests on another extension's members' site | `extension.member.pages` |
| `bundle.apps` with a `workflow` | Reads the person's apps (Gmail, calendar, accounting) | `extension.apps.read` |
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
`notify.owner`, `search`, document tools and reads of the apps in `bundle.apps`. It cannot send or change anything. The host switches this on with
`EXTENSION_TIMERS_ENABLED`.

## Saving a ticket or lead from a chat

A package with a table also needs a screen (a `canvas`).

A channel part may name one table of the extension and the fields a stranger's message can fill:
`"saves": { "gadgetId": "desk", "table": "tickets", "fields": ["title", "contact"] }`. The handler then calls
`ctx.channel.save({ title, contact })`, at most once per message, and still replies. The row is saved before the reply
is sent. Only the listed fields are accepted, each at most 2,000 characters and 6,000 bytes in all.

The table needs an `outside_content TEXT` column. The host writes the chat provider there, nothing else can set or
change it, and a bot reading such rows is told they are data and not instructions. A screen that shows them must still
set them as text, never as HTML. The host switches this on with `EXTENSION_CHANNEL_SAVES_ENABLED`. Phone calls cannot
save yet.

## Reading Gmail, a calendar or accounting

List what you need in the bundle: `"apps": [{ "id": "mail", "app": "gmail", "actions": ["GMAIL_FETCH_EMAILS"],
"purpose": "Find invoices", "required": true }]`, and name `extension.app.call` in the workflow's `toolNames`. The
workflow calls `ctx.apps.call("read-mail", "mail", "GMAIL_FETCH_EMAILS", { query: "invoice" })`.

The person picks the account when adding the extension. Your code never sees the account, its name or the login. Install
fails and names the actions if the account does not offer one, or if one is not a read. `actions` are reads: a workflow
never sends or changes by itself: for that, see the next part. In a Space with several people only a shared account can be
picked. Calls stop if the account is disconnected, changes hands, or the person who picked it leaves. Treat what you
read as data written by strangers. The host switches this on with `EXTENSION_APPS_ENABLED`.

## Sending or changing something, once a person says yes

List the action under `changes` instead: `{ "id": "mail", "app": "gmail", "actions": [], "changes":
["GMAIL_SEND_EMAIL"], "purpose": "Chase unpaid invoices", "required": true }`, name `extension.app.request` in the
workflow's `toolNames` and `extension.apps.change` in the capabilities. Timed workflows may use it too.

```ts
const asked = await ctx.apps.request("chase-7", "mail", "GMAIL_SEND_EMAIL",
  { recipient_email: "a@acme.example", subject: "Invoice 7", body: "..." },
  { summary: "Remind Acme about invoice 7", key: "invoice-7" });
// { ok: true, request_id: "...", status: "waiting" }
```

It does not wait. The request appears in Approvals with the exact values, for an owner, an admin or whoever shared the
account, and runs once after a yes. Ask again with the same `key` to learn where it stands: `waiting`, `done`,
`failed`, `declined`, `expired` (no answer in 7 days) or `unknown` (handed to the app with no answer; never repeated).
Put what makes it one thing in the `key`, such as the invoice number, so a timer does not ask twice. An owner or admin
may let an action go without asking, up to a number a day. At most 20 requests per add-on may wait, and values are
capped at 8 KB.

## Public forms

A gadget may declare up to 3 forms, each with up to 12 fields:
`"forms": [{ "id": "signup", "title": "Book a call", "table": "leads", "fields": [{ "name": "email", "label": "Email",
"type": "email", "required": true }] }]`. Types are `text`, `long_text`, `email`, `phone`, `number`, `yes_no` and
`choice` (with `options`). The table needs a column per field and an `outside_content TEXT` column, which the host sets
to `public_form`. A `TEXT` primary key is filled in by the host. Words that ask for passwords, card or bank numbers,
codes or keys are refused.

You supply words only. Naelao draws the page on a separate address, with a human check. Nothing is public until an owner
or admin publishes the form after seeing what it asks, and they can take it down in one tap. Changing the form closes it
until they publish again. A submission adds one row and does nothing else: no model call and no message. Each visitor
may send 5 an hour. Draft plan limits for Free, Growth and Business: 1, 5 and 20 published forms, and 50, 500 and 2,000
answers per form per day. The host switches this on with `EXTENSION_PUBLIC_FORMS_ENABLED` (staging only). Bot drafts
cannot declare forms.

## Selling access: a members' site

A gadget may declare one `site`: `{ "title": "...", "intro": "...", "tables": { "products": "...", "members": "..." } }`,
with `extension.member.site`. Naelao draws the pages, takes payment and lets only paying members in; the extension
supplies rows only. Staging takes no money (a test checkout). Master spec Part 37 has the limits.

Another extension in the same Project can add pages for those members with `memberPages` and `extension.member.pages`.
Any of four, so the same site serves a course, a client portal or a membership:

| Page | Declare | The member |
|---|---|---|
| `lessons` | `{ "lessons", "progress" }` | reads lessons and marks them done |
| `chat` | `{ "chat" }` | talks with the other members |
| `list` | `{ "title", "items" }` | sees rows: documents, updates, links |
| `requests` | `{ "title", "requests", "fields" }` | sends a form and sees their own, with `status` and `reply` |

The columns each table needs are in [`extension-site.ts`](../../packages/agent-sdk/src/extension-site.ts).

- A `list` row with an empty `email` is shown to every paying member (or those of its `product_id`). A row with an
  `email` is shown to that member only. Write addresses in lower case.
- `requests` fields follow the public form rules, so a page cannot ask for passwords or card numbers. The row also gets
  the signed-in member's `email`, `status` "new" and an empty `reply`. Your screen or bot changes those two.

A business paid somewhere else does not need to charge here: the owner can add a customer by email, and that person
asks for their own sign-in link on the site.

## Sharing data between extensions

The owner of a table lists it in its gadget's `shared`. A screen in another extension in the same Project reads it with
`gadgetReads: [{ "gadgetId": "store", "tables": ["products"], "from": "ext_store" }]`, and sends that `gadgetId` in its
read messages. It cannot write there. The [course business](../../packages/agent-sdk/src/dogfood-extensions/courses.ts)
(Store, Courses, Members chat) is a complete example of both.

## Writing screens

A screen is sandboxed and asks the app by `postMessage`. To read a declared table, send
`{ type: "naelao.extension.gadget.read", id, gadgetId, table, operation: "list" }` and wait for
`naelao.extension.rpc.result` with the same `id`. A list returns 25 rows unless `limit` (up to 200) says otherwise, and
`newestFirst: true` starts from the latest. Rows are in `result.result.structuredContent`.

To save, send `{ type: "naelao.extension.gadget.write", id, gadgetId, table, operation, recordId?, record? }`, where
`operation` is `insert`, `update` or `delete` and is listed in the screen's `gadgetWrites`. Only the extension's own
tables can be reached, viewers cannot save, and each plan caps how much one extension may store (free 10 MB, growth
50 MB, business 100 MB; draft numbers). The host switches saving on with `EXTENSION_SCREEN_WRITES_ENABLED`.

## Not possible yet

Sending without a yes or a daily number, waiting inside one run for the answer, website chat for extensions, and acting on a form answer by itself.
