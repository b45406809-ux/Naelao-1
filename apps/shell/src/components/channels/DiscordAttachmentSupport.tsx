import * as React from "react";
import type { ChannelMediaCapabilities } from "@/lib/api";

// D12.8.13: the Discord attachment-limit note shown on the Discord channel card. Extracted from ChannelConnect.tsx
// without changing its markup; the parent decides whether the card is Discord at all.
export type DiscordInboundAttachments = NonNullable<NonNullable<ChannelMediaCapabilities["channels"]["discord"]>["inbound_attachments"]>;

export function discordAttachmentSupportCopy(attachments: DiscordInboundAttachments): string[] {
  const mib = (bytes: number) => `${bytes / (1024 * 1024)} MiB`;
  const parts = [
    attachments.supported
      ? `Attachments: ephemeral uploads only · Naelao limit ${attachments.max_files} files, ${mib(attachments.max_file_bytes)} each and ${mib(attachments.max_total_bytes)} total · private storage for up to ${attachments.retained_up_to_days} days.`
      : "Inbound attachments are not supported.",
  ];
  if (!attachments.ordinary_server_attachments_supported) parts.push(" Ordinary server attachments are unavailable.");
  if (attachments.extension_file_handles) parts.push(" An installed channel handler can receive exact-message attachment access only after an owner approves its declared text or image mode; image access is limited to one PNG, JPEG or WebP up to 480 KiB.");
  parts.push(` ${attachments.content_type_behavior}`);
  return parts;
}

export function DiscordAttachmentSupport({ attachments, capabilitiesError }: { attachments: DiscordInboundAttachments | undefined; capabilitiesError: boolean }) {
  if (!attachments) return <p role="status" style={{ margin: "6px 0 0", fontSize: 11, color: "var(--text3)" }}>
    {capabilitiesError ? "Discord attachment support details are unavailable." : "Loading Discord attachment limits…"}
  </p>;
  return <p aria-label="Discord attachment support" style={{ margin: "6px 0 0", fontSize: 11, color: "var(--text3)", lineHeight: 1.5 }}>
    {discordAttachmentSupportCopy(attachments)}
  </p>;
}
