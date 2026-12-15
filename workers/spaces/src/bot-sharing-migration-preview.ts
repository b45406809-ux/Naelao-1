export type LegacyShareIssueCode =
  | "missing_owner"
  | "owner_not_current_member"
  | "host_not_executable"
  | "member_no_bot"
  | "member_ambiguous_bot"
  | "member_not_current_member"
  | "group_capacity_exceeded"
  | "invalid_legacy_group";

export interface LegacyShareBotCandidate {
  id: string;
  created_by: string | null;
  default_agent_id: string | null;
  status: string;
  role: string | null;
}

export interface LegacyShareProjectCandidate extends LegacyShareBotCandidate {
  visibility: string;
}

export interface LegacyShareProjectPreview {
  candidate: boolean;
  guestBotIds: string[];
  issues: LegacyShareIssueCode[];
}

/** Classify one legacy shared/public project without mutating data or returning member identities. */
export function previewLegacySharedProject(input: {
  project: LegacyShareProjectCandidate;
  projectMemberUserIds: string[];
  currentSpaceMemberUserIds: string[];
  bots: LegacyShareBotCandidate[];
}): LegacyShareProjectPreview {
  const { project } = input;
  if (project.status !== "active" || project.role === "space") {
    return { candidate: false, guestBotIds: [], issues: [] };
  }
  const formerUsers = new Set(input.projectMemberUserIds.filter((userId) => userId !== project.created_by));
  const publicProject = project.visibility === "public";
  if (publicProject) {
    for (const userId of input.currentSpaceMemberUserIds) {
      if (userId !== project.created_by) formerUsers.add(userId);
    }
  }
  const candidate = publicProject || formerUsers.size > 0;
  if (!candidate) return { candidate: false, guestBotIds: [], issues: [] };

  const issues = new Set<LegacyShareIssueCode>();
  const currentMembers = new Set(input.currentSpaceMemberUserIds);
  if (!project.created_by) issues.add("missing_owner");
  else if (!currentMembers.has(project.created_by)) issues.add("owner_not_current_member");
  if (!project.default_agent_id) issues.add("host_not_executable");

  const guestBotIds = new Set<string>();
  for (const userId of formerUsers) {
    if (!currentMembers.has(userId)) {
      issues.add("member_not_current_member");
      continue;
    }
    const matches = input.bots.filter((bot) =>
      bot.id !== project.id && bot.created_by === userId && bot.status === "active" &&
      bot.default_agent_id !== null && bot.role !== "space"
    );
    if (matches.length === 0) issues.add("member_no_bot");
    else if (matches.length > 1) issues.add("member_ambiguous_bot");
    else {
      const match = matches[0];
      if (match) guestBotIds.add(match.id);
    }
  }
  if (guestBotIds.size > 4) issues.add("group_capacity_exceeded");
  return { candidate: true, guestBotIds: [...guestBotIds].sort(), issues: [...issues].sort() };
}

export interface LegacyGroupPreview {
  threadId: string;
  hostBotId: string | null;
  memberBotIds: string[];
}

/** Validate explicit legacy group project IDs against current bots and the approved five-bot cap. */
export function previewLegacyGroup(input: {
  group: LegacyGroupPreview;
  bots: LegacyShareBotCandidate[];
  currentSpaceMemberUserIds: string[];
}): LegacyShareIssueCode[] {
  const members = new Set(input.group.memberBotIds);
  const hostId = input.group.hostBotId;
  if (!hostId || input.group.memberBotIds[0] !== hostId || members.size < 2 || members.size !== input.group.memberBotIds.length) {
    return ["invalid_legacy_group"];
  }
  if (members.size > 5) return ["group_capacity_exceeded"];
  const byId = new Map(input.bots.map((bot) => [bot.id, bot]));
  const host = byId.get(hostId);
  const issues = new Set<LegacyShareIssueCode>();
  if (!host?.created_by) issues.add("missing_owner");
  else if (!input.currentSpaceMemberUserIds.includes(host.created_by)) issues.add("owner_not_current_member");
  if (!host?.default_agent_id || host.status !== "active" || host.role === "space") issues.add("host_not_executable");
  for (const botId of members) {
    if (botId === hostId) continue;
    const guest = byId.get(botId);
    if (!guest || guest.status !== "active" || !guest.default_agent_id || guest.role === "space") {
      issues.add("invalid_legacy_group");
    } else if (!guest.created_by) issues.add("missing_owner");
    else if (!input.currentSpaceMemberUserIds.includes(guest.created_by)) issues.add("member_not_current_member");
  }
  return [...issues].sort();
}
