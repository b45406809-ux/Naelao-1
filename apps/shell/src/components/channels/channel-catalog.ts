// Channel catalog for the assistant's channel setup (D12.8.13). Data only: one entry per channel the
// owner can connect. Components per channel live beside this file; ChannelConnect.tsx re-exports
// CHANNELS so existing importers keep working.

export type ChannelId = "telegram" | "slack" | "discord" | "whatsapp" | "email" | "website";

export const CHANNELS: Array<{
  id: ChannelId;
  name: string;
  /** Why an owner would pick this one, in their terms. */
  pitch: string;
  /** Whether Naelao can host the connection, or the owner must bring their own app. */
  pairable: boolean;
  /** What the owner is looking for on the BYO path, in the provider's own words. */
  secretLabel: string;
  where: string;
}> = [
  {
    // First on purpose: free, no business verification, no per-message billing and no 24-hour
    // reply window — the easiest channel for a business with no budget to actually start on.
    id: "telegram",
    name: "Telegram",
    pitch: "Free, instant, works anywhere. The quickest way to start.",
    pairable: true,
    secretLabel: "Webhook Secret Token",
    where: "a token you choose yourself, then pass as secret_token when you call Telegram's setWebhook",
  },
  {
    id: "slack",
    name: "Slack",
    pitch: "For a team that already lives in Slack.",
    pairable: true,
    secretLabel: "Signing Secret",
    where: "Slack app → Basic Information → App Credentials → Signing Secret",
  },
  {
    id: "discord",
    name: "Discord",
    pitch: "For a community server.",
    pairable: true,
    secretLabel: "Public Key",
    where: "Discord Developer Portal → your app → General Information → Public Key",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    pitch: "Where most customers already are, in most of the world.",
    pairable: true,
    secretLabel: "App Secret",
    where: "Meta for Developers → your app → Settings → Basic → App Secret",
  },
  {
    id: "email",
    name: "Email",
    pitch: "Your business already has an address — nothing to set up.",
    pairable: false,
    secretLabel: "Webhook Signing Key",
    where: "Your inbound email provider's webhook settings (e.g. Mailgun signing key)",
  },
];

/** D12.M8: not a provider channel (nothing to pair and no secret), listed after them in channel settings. */
export const WEBSITE_CHAT: (typeof CHANNELS)[number] = {
  id: "website",
  name: "Website chat",
  pitch: "A chat button on your own website.",
  pairable: false,
  secretLabel: "",
  where: "",
};
