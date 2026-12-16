import * as React from "react";
import { BotAvatar } from "@/lib/botAvatar";

export type GroupMemberBarMember = { projectId: string; botName: string; projectName: string };

// D22.W8: the strip above the composer in a group chat that lists the bots in the room and the reply rule. It is
// presentational; the share button stays owned by Chat.tsx (it opens the publish dialog state).
export function GroupMemberBar({
  members,
  isLoading,
  canPublishGroupFile,
  publishLoading,
  onSharePublish,
}: {
  members: GroupMemberBarMember[];
  isLoading: boolean;
  canPublishGroupFile: boolean;
  publishLoading: boolean;
  onSharePublish: () => void;
}) {
  return (
    <div data-testid="group-member-bar" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "6px 12px", fontSize: 11.5, color: "var(--text3)" }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        {members.map((member) => (
          <span key={member.projectId} style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--text2)" }}>
            <BotAvatar id={member.projectId} name={member.botName} size={18} />
            {member.botName} <span style={{ color: "var(--text3)" }}>· {member.projectName}</span>
          </span>
        ))}
      </span>
      <span>{isLoading ? "Bots are replying…" : "@name to ask one bot; no mention = everyone replies in turn"}</span>
      {canPublishGroupFile && (
        <button type="button" onClick={onSharePublish} disabled={publishLoading}
          style={{ border: "1px solid var(--border)", borderRadius: 999, padding: "5px 10px", background: "var(--surface)", color: "var(--text1)", cursor: "pointer" }}>
          Share a bot file
        </button>
      )}
    </div>
  );
}
