import * as React from "react";
import type { BotGroupAccessPreset, BotGroupInvitation } from "@/lib/api";

// D03 bot page split: invitations for the viewer's bots to join a group. Accept/decline calls stay with the page.
export function BotGroupInvitationsSection({ invitations, botNameById, acceptedPresets, acceptedPresetOptions, actionId, onPresetChange, onRespond }: {
  invitations: BotGroupInvitation[];
  botNameById: Map<string, string>;
  acceptedPresets: Record<string, BotGroupAccessPreset>;
  acceptedPresetOptions: (invitation: BotGroupInvitation) => BotGroupAccessPreset[];
  actionId: string | null;
  onPresetChange: (invitationId: string, preset: BotGroupAccessPreset) => void;
  onRespond: (invitation: BotGroupInvitation, accept: boolean) => void;
}) {
  if (invitations.length === 0) return null;
  return (
    <section aria-label="Bot group invitations" className="lp-bx-sub">
      <h3>Invitations for your bots</h3>
      {invitations.map((invitation) => <div key={invitation.id} className="lp-bx-line">
        <span><strong>{invitation.title ?? "Bot group"}</strong> · for {botNameById.get(invitation.member_bot_id) ?? "your bot"} · requests {invitation.requested_preset.replaceAll("_", " ")}{invitation.requested_target ? ` for ${invitation.requested_target}` : ""}</span>
        <span className="lp-bx-row-actions">
          <select aria-label={`Access for ${botNameById.get(invitation.member_bot_id) ?? "invited bot"}`} value={acceptedPresets[invitation.id] ?? invitation.requested_preset} onChange={(event) => onPresetChange(invitation.id, event.target.value as BotGroupAccessPreset)}>
            {acceptedPresetOptions(invitation).map((preset) => <option key={preset} value={preset}>Accept {preset.replaceAll("_", " ")}</option>)}
          </select>
          <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" disabled={actionId !== null} onClick={() => onRespond(invitation, true)}>{actionId === invitation.id ? "Saving…" : "Accept"}</button>
          <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={actionId !== null} onClick={() => onRespond(invitation, false)}>Decline</button>
        </span>
      </div>)}
    </section>
  );
}
