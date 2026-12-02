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

- Ruling: client-side tools in RunAgentInput (`tools`) are ignored. Why: tool use is gated by the run's
  permissions, approvals and billing, and a client-declared tool would bypass that. Cost if wrong: map
  declared frontend tools to AG-UI tool calls that the client answers. That needs a resume path in the run.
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
