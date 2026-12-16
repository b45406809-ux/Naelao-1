import * as React from "react";
import type { BotOwnershipTransfer, SpaceMember } from "@/lib/api";

// D03 bot page split: incoming and outgoing bot ownership offers. Requests stay with the page.
export function memberNameForTransfer(transfer: BotOwnershipTransfer, members: SpaceMember[]): string {
  const id = transfer.direction === "incoming" ? transfer.from_user_id : transfer.to_user_id;
  return members.find((member) => member.end_user_id === id)?.display_name?.trim() || "a Space member";
}

export function BotOwnershipOffersSection({ transfers, members, actionId, onRespond }: {
  transfers: BotOwnershipTransfer[];
  members: SpaceMember[];
  actionId: string | null;
  onRespond: (transfer: BotOwnershipTransfer, action: "accept" | "decline" | "cancel") => void;
}) {
  if (transfers.length === 0) return null;
  return (
    <section aria-label="Bot ownership offers" className="lp-bx-sub">
      <h3>Bot ownership offers</h3>
      {transfers.map((transfer) => {
        const memberName = memberNameForTransfer(transfer, members);
        return <div key={transfer.id} className="lp-bx-line">
          <span>{transfer.direction === "incoming"
            ? <>Accept ownership of <strong>{transfer.bot_name}</strong> from {memberName}? Existing owner chats stay private to their creator, and accepted guest groups must invite the bot again.</>
            : <>Ownership offer for <strong>{transfer.bot_name}</strong> is waiting for {memberName}.</>}</span>
          <span className="lp-bx-row-actions">
            {transfer.direction === "incoming" ? <>
              <button type="button" className="lp-bx-btn lp-bx-btn-dark lp-bx-btn-sm" disabled={actionId !== null} onClick={() => onRespond(transfer, "accept")}>{actionId === transfer.id ? "Saving…" : "Accept ownership"}</button>
              <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={actionId !== null} onClick={() => onRespond(transfer, "decline")}>Decline</button>
            </> : <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={actionId !== null} onClick={() => onRespond(transfer, "cancel")}>{actionId === transfer.id ? "Canceling…" : "Cancel offer"}</button>}
          </span>
        </div>;
      })}
    </section>
  );
}
