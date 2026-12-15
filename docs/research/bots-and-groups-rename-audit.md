# Public naming audit: bots and chats (P6.1)

Date: 2026-12-04. Source ref: `eab3fad6` (`Mcbt5s-Backup-2`). This is an additive compatibility audit for P6 of the [single-owner bots plan](single-owner-bots-groups-caller-pays-and-rename-plan.md). Internal project identifiers, database tables/columns, Durable Object names, storage prefixes and worker bindings remain unchanged.

## Product naming contract

- A user-facing **bot** is the existing project-backed runtime (`projects.id` remains the internal key). Use `botId` for new public SDK/API parameters.
- A user-facing **chat** is the human conversation attached to a bot. Owner, group and customer chat kinds stay distinct. Internal `thread_id`, `session_id`, thread tiers and session transport remain available behind the public chat contract.
- A **session** still describes runtime lifecycle/history where that is its actual meaning; do not blindly rename scheduled/heartbeat run history to chat.
- Keep existing project and thread/session routes, SDK methods and serialized fields as deprecated aliases for at least one compatibility period. New names must call the same authorization and billing code; aliases must not create a weaker path.
- Add one code comment near the public mapping that “project = bot” internally. Do not rename storage, Durable Object, migration, workspace, or internal worker identifiers.

## Surfaces found

| Surface | Source paths / current contract | P6 handling |
|---|---|---|
| Shell navigation and bot list | `apps/shell/src/app/p/[slug]/(shell)/bots/page.tsx`, `projects/page.tsx`, `projects/all/page.tsx`, `projects/[projectId]/page.tsx`, `spaces/page.tsx`, `spaces/[spaceId]/page.tsx`; current page title/copy includes “Project Bots”, “Project Bot”, “project's own threads”. | Keep the bots route canonical. Replace user-visible project-backed bot wording with “bot”. Retain the Space system bot as a labeled special system bot. |
| Shell URL routes | `/p/:slug/projects/:projectId`, `/projects/:projectId/threads/:threadId`, `/threads`, `/sessions/:sessionId`; links are generated in project detail, chat, session and new-chat pages. | Add `/p/:slug/bots/:botId/chats/:chatId` and bot list aliases, route both new and old paths through the same page/auth checks, redirect old paths without losing query state. Keep `/threads`/`/sessions` aliases where needed. |
| Shell chat controls and copy | `components/Chat.tsx`, `threads/page.tsx`, `projects/[projectId]/threads/[threadId]/page.tsx`, `sessions/[sessionId]/page.tsx`, `new/page.tsx`, `layout.tsx`; `apps/shell/src/lib/chat-kinds.ts`. | Replace human-facing thread/session labels with chat labels. Preserve distinctions for scheduled run/session history; route names can alias. |
| Settings, integrations and admin | `components/ChannelConnect.tsx`, `WhatsAppMemberAccessPanel.tsx`, `AssistantSidePanels.tsx`, `ProjectDecisionReviewPanel.tsx`, `WorkflowPlanComposer.tsx`, `lib/user-facing-errors.ts`. | Rename bot-scoped labels; review “shared across project members” and “project-member workflow role” against group guest semantics. Keep persisted `PROJECT_*` installation scopes until P7 defines group extension authorization. |
| Product API routes | `workers/spaces/src/index.ts`: `/spaces/:spaceId/projects` list/create/detail/update/delete, `/projects/:projectId/extensions`, `/members`, `/workspace`, `/memory`, `/usage`, `/spend`, `/workflows`, `/assistant-access`, and `/threads`; many internal/admin endpoints use the same IDs. Router and product-session allowlists also match exact paths. | Add canonical `/spaces/:spaceId/bots` and `/bots/:botId/...` aliases for public bot operations; add chat aliases under bot route. Keep old public routes as deprecated adapters into the same handler. Do not expose internal-only paths. Update Router allowlists and positive/negative route tests. Legacy migration/preview/retirement endpoints remain separately scoped. |
| Agent/session APIs | `workers/agents/src/index.ts`: `/spaces/:spaceId/sessions/:sessionId/...` for messages, approvals, uploads, run/mention, context and external-channel lifecycle; `/projects/:projectId/...` for bot configuration/runtime. | Introduce bot/chat-named aliases only for public contracts; keep session IDs for runtime transport and internal approval/run tools. Preserve exact tenant, owner, membership, group-authority and caller-pays checks. |
| Client SDK | `packages/client-sdk/src/index.ts` currently exposes `Session`, `Message`, `sessions.{list,create,end}`, `messages.{list,send,stream}`. | Add `Chat`, `Bot`, `bots`, and `chats` API/method names. Keep `Session`/`sessions`/`messages` as deprecated aliases where semantics match; avoid falsely mapping scheduled sessions to chats. Add compatibility tests for old and new calls. |
| Agent SDK | `packages/agent-sdk/src/index.ts`, `types.ts`, `runtime-context.ts`, `extensions.ts`, `blueprint.ts`, `template-project-runtime.ts`; exports include `RuntimeProject`, `BlueprintProject`, `ProjectRuntimeContext`, `ProjectMode`, `ProjectKind`, `ThreadTier`, `RuntimeThread`, `projectId`, and project-oriented tool/memory contracts. | Add bot/chat-named public aliases and fields without removing old types. Mark old names deprecated in comments/TSDoc. Map `BotRuntimeContext` and chat types to the existing internal structures. Keep blueprint schemas and signed payload versions backward-compatible. |
| Templates and first-party extension content | `packages/agent-sdk/src/dogfood-extensions/index.ts`, `foundry-template-studio-canvas.ts`, `templates/*`, `apps/shell/src/app/p/[slug]/(shell)/spaces/page.tsx`, `apps/shell/src/app/p/[slug]/(shell)/agents/*`. | Replace visible Project/Thread/Session wording in template UI and operator-facing instructions. Preserve schema keys and signed bundle compatibility. Review Space Assistant terminology against the existing Space bot decision. |
| Docs and generated inventories | `docs/` product, SDK, operational and research docs; `docs/ui-feature-inventory.md`, `docs/quality/FEATURE_INVENTORY.md`, `infra/generated/quality/*`. | Separate user/developer documentation from implementation records and historical checkpoints. Update current public docs and examples; preserve historic records with a note where editing would falsify what shipped. Regenerate only inventories explicitly maintained by their generator. |

## Compatibility and verification requirements

1. Route aliases call the same authorization handler; test old and new URLs for equal allowed/denied outcomes, including cross-Space bot IDs, former members, viewers and private chats.
2. Serialization supports old `project_id`, `thread_id`, `session_id` fields and new `bot_id`, `chat_id` fields during the compatibility period. Reject conflicting dual identifiers rather than selecting one silently.
3. SDK types/methods preserve runtime behavior and add deprecation tags. Test existing consumer compile fixtures and new bot/chat examples.
4. Shell route changes preserve existing bookmarks, query text, selected Space and in-progress chat. Verify old URLs redirect and new URLs refresh successfully.
5. Do not rename project tables, `project_id` columns, project Durable Objects, project workspace prefixes, `group_project_ids`, thread tiers, session transport IDs, or migrations.

## Ruling

Ruling: use `/spaces/:spaceId/bots` and `/spaces/:spaceId/bots/:botId/chats` as canonical public resource routes, and keep the existing `/projects`, `/threads` and `/sessions` routes as deprecated adapters — this gives public APIs the promised bot/chat vocabulary while preserving clients and deep links — cost if wrong: a later API version may need to support a shorter top-level `/bots` route as well.

## Checkpoint

| Substep | Commit | Evidence | Next |
|---|---|---|---|
| P6.1 — naming and compatibility audit | `924f581a` | `rg` sweep across Shell, SDK, templates and routes; key path/type families and compatibility requirements recorded above; `git diff --check` passed. Docs-only CI/deploy are skipped by workflow path filters. | Done. Implement P6.2 Shell-visible labels, then route aliases in their own checkpoint. |
