# Collaboration modelled on Grok Bot's Team Bots

Owner request (2026-12-01): "Our Collab system of team room scratch pad etc seems low vs grokbot s
how does grokbot do it copy that" → "Implement all". This copies the mechanics, not the
branding or look.

**Updated 2026-12-23 (D04.W12).** The [master spec](../specs/naelao-master-spec.md) §1.2 is the current model: a bot
has one owner (no Managers or Collaborators), there are three chat kinds (owner, Project, customer), and the caller
pays by default. Where this note says otherwise, the spec wins.

Sources: [Team Bots docs](https://docs.grok.com/grok-bot/team-bots),
[Grok Bot 1.0 overview](https://flaviocopes.com/grok-bot-1-0/),
[xAI announcement](https://x.ai/news/introducing-grok-bot).

## Model

| Grok Bot | Naelao | Where |
|---|---|---|
| Each person's chat with a shared bot is private, even from its owner | **Chats**: `tier_4_scratchpad` threads, listed and readable only by `created_by` | `apps/shell/src/lib/chat-kinds.ts`, SpaceDO `listThreads`/`getThread` |
| Shared chats (channels, threads, group chats); the bot answers on @mention | **Group chats**: every other tier. Several per project. The bot runs on `@bot`, `@<project>`, `@<project> bot` or `@<bot name>`, or while the sender is the only person who has written there | `botShouldAnswer` in `chat-kinds.ts`, `Chat.tsx` send path |
| What the bot learns about you stays in your chats | `project_facts.owner_user_id`: a fact learned in a person's private chat is personal and is recalled only in that person's private chats | SpaceDO v169, `memoryWriteScope`, `recallProjectFacts` |
| Team memory; a collaborator's lesson becomes a suggestion the owner or a Manager approves | Group-chat facts from owners/editors (and space owners/admins, system writers) apply at once; anyone else's go to `project_memory_suggestions`. They are reviewed in the **Review learnings** panel on the project page | SpaceDO `listMemorySuggestions`/`decideMemorySuggestion`, spaces route `/spaces/:id/projects/:pid/learnings`, `LearningsReview.tsx` |
| In shared chats the bot uses its owner's apps, not yours | In a group chat connectors resolve to the shared business account only (`x-naelao-connector-scope: business`). A person's own account is used only in their private chat | `NaelaoAgentDO.isSharedChatSession`, `ScriptEngineEnv.sharedChat`, `mcp-connector.hubHeaders` |
| Owner / Manager / Collaborator | Not copied: a bot has exactly one owner, with an accepted ownership transfer. Others reach it through group chats | SpaceDO `bot_ownership_transfers`, `bot-owner-authority.ts` |

## Rulings

- Replaced ruling: **the caller pays** by default; a Project owner may fund a pool, and a bot owner sets the model
  guests get (master spec §1.2 item 5, D04.W7, D10.8.10). Until that is built the Space's plan still pays.
- Ruling: action approvals stay with space owners and admins, not with "only the asker". Why: the
  approval gate is a security boundary (`requireApprovalAuthority`). Grok's asker-only cards are
  about using the asker's own accounts, and group chats now never use personal accounts. Cost if
  wrong: an asker-scoped consent card for personal connectors in group chats.
- Replaced ruling: mentions are also routed by the server (D04.W5); the client check is only a hint.
- Ruling: the encrypted-notes "Private scratchpad" page is retired. `tier_4` threads now open the
  bot chat; Space bot chats were wrongly landing on that page. The agent-sdk sealing helpers
  remain.
- Ruling: the Space bot gets private Chats only, no auto team room and no "New group chat" button.
  Group chats with it can still be created through the API. Cost if wrong: show the button.
- Unknown chat kind (lookup failed) counts as a group chat for connector purposes. This fails
  closed toward the business account.
- Vault egress (`code-exec` vault proxy) still passes the acting user; only the MCP connector path
  is forced to the business account. Follow-up: carry `prefer_scope: business` through vault
  egress for group chats.

## Not done here

- Per-person usage attribution (above).
- Meetings and Slack/Teams channel parity: Naelao channels go through channel extensions, not
  this thread model.
- A rendered "@" autocomplete in the composer; today the placeholder says how to mention the bot.
