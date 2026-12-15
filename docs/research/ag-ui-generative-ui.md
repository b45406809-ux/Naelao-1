# AG-UI and generative UI in chat

Owner request (2026-12-01): "CopilotKit and AG-UI we need more of ai ui in chat". Chosen: **AG-UI + own UI**.
Naelao speaks the open AG-UI protocol and draws UI with its own components. It does not use CopilotKit's
React components inside the shell.

## What the bot can show

The `ui.render` tool (prebuilt `generative-ui`) is in every planner's baseline, so every chat bot has it. It
takes `{component, props}`. The component must be on this whitelist:

| component | props |
|---|---|
| table | `title?`, `columns[]`, `rows[][]` (≤20 columns, ≤500 rows; sortable in chat) |
| chart | `title?`, `kind` bar/line/pie, `labels[]`, `series[{name, values[]}]` (SVG; data table under "Data") |
| form | `title?`, `fields[{name, label, type, options?, required?, value?}]`, `submitLabel?`; answers go back as the person's next message |
| progress | `title?`, `items[{label, status todo/doing/done/failed}]` |
| diff | `path?`, `before`, `after` (line diff) |
| file | `name`, `path?`, `url?` (https or same-site path only), `size?`, `mime?` |
| metrics | `title?`, `items[{label, value, delta?}]` |

Props are capped at 64 KB. They are validated in `packages/agent-sdk/src/generative-ui.ts`, by the tool and
again by the chat. Nothing is rendered as HTML or run as code.

## How it travels

- **Saved answer.** When a run succeeds, each distinct successful `ui.render` from its trace is appended to
  the answer as a fenced `naelao-ui` JSON block (`NaelaoAgentDO`, before the answer is saved). Reloads,
  history and other clients therefore keep the UI. A client without a renderer shows readable JSON.
- **Chat.** `Markdown.tsx` splits out valid blocks and draws them through `GenerativeUi.tsx`. A block that
  fails validation stays as ordinary text.
- **AG-UI stream.** `GET .../agent/runs/:runId/stream?protocol=ag-ui` emits standard AG-UI events.
  `createAgUiTranslator` in `packages/agent-sdk/src/ag-ui.ts` derives them from the same run snapshots the
  Naelao stream polls:
  - Lifecycle: RUN_STARTED, then RUN_FINISHED or RUN_ERROR.
  - Text: TEXT_MESSAGE_START, TEXT_MESSAGE_CONTENT, TEXT_MESSAGE_END.
  - Tool calls: TOOL_CALL_START, TOOL_CALL_ARGS, TOOL_CALL_END, TOOL_CALL_RESULT.
  - Steps and state: STEP_STARTED and STEP_FINISHED (one pair per step), STATE_SNAPSHOT.
  - CUSTOM `naelao.ui` (a render), `naelao.activity` (full step detail) and `naelao.waiting` (approval or
    question).
- **CopilotKit and other AG-UI clients.** `POST .../agent/ag-ui` takes a RunAgentInput. It:
  1. Saves the newest user message to the thread, using the message `id` as the dedupe key.
  2. Starts the run through `/agent/run`, with the same admission, billing and approvals as the chat.
  3. Streams the AG-UI events back.

  `forwardedProps` may set `project_id`, `model` and `agent_definition_id`.

## Rulings

- Client-side tools in RunAgentInput (`tools`) are supported as **app tools** (below). The earlier ruling
  that ignored them is withdrawn: they run in the person's own browser with the person's own access, so
  they bypass nothing. What was missing was a way to pause and resume the run, which now exists.

## App tools

An app tool is a tool the person's app declares and runs itself. The bot sees it as `app.<name>`.

There are two sources:
- **AG-UI clients** (CopilotKit and others) list tools in `RunAgentInput.tools`. Source `ag-ui`.
- **Naelao micro-apps** in the canvas send `{type: "naelao.app-tools.register", tools}` by postMessage.
  Source `micro-app:<appId>`. The shell replies with `naelao.app-tools.registered` (`ok`, or `error`).

The flow:
1. The chat sends the tools with the message as `app_tools` and `app_tool_source` on `/agent/run`. The
   limits are 20 tools, 8 KB per schema and 32 KB in total (`packages/agent-sdk/src/app-tools.ts`).
2. When the bot calls `app.<name>`, the loop opens a HITL row of kind `app_tool` and the run pauses. The row
   records the caller's user id and the session. The run's `pending_question.app_tool` holds
   `{call_id, name, args, source}`.
3. The app runs the tool. In an AG-UI stream the call arrives as a standard frontend tool call
   (TOOL_CALL_START/ARGS/END with `toolCallId = call_id`), then RUN_FINISHED. In Naelao's chat, the shell
   posts `{type: "naelao.app-tool.call", id, name, args}` to the micro-app, which answers
   `{type: "naelao.app-tool.result", id, ok, output | error}`. If there is no answer within 60 seconds,
   or the app has been closed, the result is a failed result.
4. The result goes back through `POST /spaces/:spaceId/sessions/:sessionId/agent/app-tools/results`
   (`{call_id, ok, output?, error?}`), or as an AG-UI `tool` message with that `toolCallId`. Only the person
   whose run made the call, in the same session, can answer it. Results over 32 KB are replaced by a note.
5. The run resumes with the result as a completed step named `app.<name>`.

App-tool rows never appear in the approvals inbox. Admins cannot approve them or answer them. They expire
on the usual approval TTL.
- Ruling: renders are appended to the final answer rather than placed where the bot called them. Why: the
  loop has a single final output. Cost if wrong: the reasoner would place the blocks itself.
- Ruling: in the Naelao stream, renders appear when the answer is final. AG-UI clients get them live as
  CUSTOM events. Cost if wrong: the shell would draw `naelao.activity` ui.render steps as they arrive.
- Ruling: a run that cannot start (for example 402 or 403) returns 200 with RUN_STARTED and RUN_ERROR. The
  RUN_ERROR carries the original `error_code`. Why: AG-UI clients expect an event stream.

## Not done

- Live drawing of renders in the shell before the answer is final.
- Thinking events (AG-UI THINKING_*). Reasoning text is only in `naelao.activity` today.
- Shared state editing (STATE_DELTA from the client).
