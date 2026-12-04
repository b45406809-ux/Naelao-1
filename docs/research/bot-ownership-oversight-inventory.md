# Bot ownership transfer and Space oversight inventory

P4 source audit for the [single-owner bots plan](single-owner-bots-groups-caller-pays-and-rename-plan.md).
The audit records the pre-P4 behavior and the first implementation slice; it is not a deployed
acceptance report.

## Existing behavior found

| Requirement | Existing implementation | P4 gap |
|---|---|---|
| Ownership transfer | No transfer route or pending-transfer model existed. `projects.created_by` and the implicit `project_members` owner row represented current ownership. | Recipient acceptance and atomic ownership switch were missing. |
| Settings oversight | `GET /spaces/:spaceId/projects/:projectId` is routed through the verified Space identity and SpaceDO's private-project check permits Space owners/admins to inspect project configuration. | No handoff mechanism existed to change the bot owner. |
| Usage oversight | `GET /spaces/:spaceId/projects/:projectId/usage` requires Space admin membership and then uses the SpaceDO automation-access check. | Already present; no private-chat access is needed. |
| Pause | Project lifecycle supports `active` and `archived`. Archiving retires coordination facts/proposals and is also used by project deletion. | There was no reversible bot pause. Archiving must not be repurposed as pause. |
| Group removal | `DELETE /spaces/:spaceId/groups/:threadId/members/:botId` reaches `SpaceDO.removeBotFromGroup`, which authorizes only the host bot owner; a regular group owner may also leave their own bot. | Space owners/admins cannot remove a guest bot. They must not be granted group transcript access as a side effect. |
| Private owner chats | Tier-4 chat listing and direct reads check `threads.created_by`; group reads separately require accepted bot-group ownership. Project-private visibility is an additional filter for ordinary project threads. | A transferred bot must not make the prior owner's chats visible to the new owner or Space admins. Historical chats should remain available only to their creator. |

## First transfer implementation slice

P4.1 adds migration 174 and product-session-routed request, inbox, accept, decline and cancel
operations. SpaceDO checks the current project owner, active same-Space membership, and recipient
identity. Acceptance switches `projects.created_by`, project owner membership, and guest-model
policy in one Durable Object transaction. Host-group ownership follows the bot, while accepted or
pending guest memberships are removed and host-pool opt-in is cleared. The former owner's tier-4
chats remain creator-only and are read-only because the former owner no longer has bot management
authority.

Transfers fail closed for the Space bot and for bots with other project members besides the current
owner and recipient. This avoids silently deleting legacy collaborators before P5 migrates project
sharing into groups. The incoming owner sees the bot name and inviter's Space user ID, but no email
or chat content. The current owner can cancel an outstanding offer.

## P4 work still required

- Confirm P4.1 with CI and staging after push; run the focused ownership-transfer tests in CI.
- Add a reversible owner/admin pause control with a server-side run-admission check. Do not use
  `archived`, which has retirement/deletion semantics.
- Let Space owners/admins remove a bot from groups through metadata-only membership oversight,
  without granting access to group messages or private owner chats.
- Verify settings and usage access, old/new owner authority around transfer, pause/resume admission,
  and admin group removal using available non-destructive evidence. Two-owner live acceptance stays
  blocked until another authorized account and natural quota are available.
