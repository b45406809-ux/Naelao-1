import { describe, expect, it } from "vitest";
import { previewLegacyGroup, previewLegacySharedProject, type LegacyShareBotCandidate } from "./bot-sharing-migration-preview";

const bot = (id: string, owner: string | null, extra: Partial<LegacyShareBotCandidate> = {}): LegacyShareBotCandidate => ({
  id, created_by: owner, default_agent_id: `agent-${id}`, status: "active", role: null, ...extra,
});

describe("legacy sharing migration preview", () => {
  it("maps a former project member to their unique current bot without returning owner data", () => {
    const project = { ...bot("host", "alice"), visibility: "private" };
    const preview = previewLegacySharedProject({
      project,
      projectMemberUserIds: ["alice", "bob"],
      currentSpaceMemberUserIds: ["alice", "bob"],
      bots: [project, bot("guest", "bob")],
    });
    expect(preview).toEqual({ candidate: true, guestBotIds: ["guest"], issues: [] });
  });

  it("quarantines missing, non-member and ambiguous owners and the five-bot overflow", () => {
    const project = { ...bot("host", "alice"), visibility: "public" };
    const members = ["alice", "bob", "carol", "dana", "erin", "frank", "gina", "gone"];
    const preview = previewLegacySharedProject({
      project,
      projectMemberUserIds: [],
      currentSpaceMemberUserIds: members.slice(0, -1),
      bots: [project, bot("b", "bob"), bot("c1", "carol"), bot("c2", "carol"), bot("d", "dana"), bot("e", "erin"), bot("f", "frank"), bot("g", "gina")],
    });
    expect(preview.issues).toEqual(expect.arrayContaining(["member_ambiguous_bot", "group_capacity_exceeded"]));
    expect(preview.guestBotIds).toEqual(["b", "d", "e", "f", "g"]);
    const missing = previewLegacySharedProject({
      project: { ...project, created_by: null },
      projectMemberUserIds: ["former"], currentSpaceMemberUserIds: members,
      bots: [bot("host", null)],
    });
    expect(missing.issues).toContain("missing_owner");
    expect(missing.issues).toContain("member_not_current_member");
  });

  it("excludes the Space singleton and validates explicit legacy group participants", () => {
    const spaceBot = { ...bot("space", null), role: "space", visibility: "public" };
    expect(previewLegacySharedProject({ project: spaceBot, projectMemberUserIds: [], currentSpaceMemberUserIds: ["alice"], bots: [spaceBot] }))
      .toEqual({ candidate: false, guestBotIds: [], issues: [] });
    expect(previewLegacyGroup({
      group: { threadId: "thread", hostBotId: "host", memberBotIds: ["host", "guest"] },
      bots: [bot("host", "alice"), bot("guest", "bob")], currentSpaceMemberUserIds: ["alice", "bob"],
    })).toEqual([]);
    expect(previewLegacyGroup({
      group: { threadId: "thread", hostBotId: "host", memberBotIds: ["host", "guest", "extra"] },
      bots: [bot("host", "alice"), bot("guest", "bob")], currentSpaceMemberUserIds: ["alice", "bob"],
    })).toContain("invalid_legacy_group");
    expect(previewLegacyGroup({
      group: { threadId: "thread", hostBotId: "host", memberBotIds: ["guest", "host"] },
      bots: [bot("host", "alice"), bot("guest", "bob")], currentSpaceMemberUserIds: ["alice", "bob"],
    })).toContain("invalid_legacy_group");
  });
});
