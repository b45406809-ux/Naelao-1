"use client";

import * as React from "react";
import { botColor, botColorByName, initialOf, type BotColor } from "@/lib/bot-color";
import { AVATAR_ART, type AvatarArt } from "./avatar-art";
import { Icon } from "./icons";

/** Bright line colours used on the dark avatar tile, by identity colour. */
export const TILE_INK: Record<string, string> = {
  orange: "#FF8F57", blue: "#7D96FF", teal: "#3FC1C9", green: "#55C97F", purple: "#A98BFF", yellow: "#F2C14E", pink: "#FF6FA8", sky: "#9AD0F5",
};
/** The colour names a stored avatar key may use. */
const KEY_INK: Record<string, string> = { blue: "blue", violet: "purple", teal: "teal", pink: "pink", orange: "orange", green: "green", yellow: "yellow", sky: "sky" };

export const RIBBON_ARTS = (Object.keys(AVATAR_ART) as AvatarArt[]).filter((art) => art !== "fold");

/** What to draw for a bot: its picked avatar, or the fold in the bot's own colour. */
export function avatarLook(id: string, key?: string | null): { art: AvatarArt | "letter"; ink: string } {
  // Every bot colour name has a tile ink; orange is only for the type checker.
  const own = TILE_INK[botColor(id).name] ?? "#FF8F57";
  const [kind, shape, color] = (key ?? "").split(":");
  if ((kind !== "ribbon" && kind !== "origami-drop") || !shape) return { art: "fold", ink: own };
  const ink = TILE_INK[KEY_INK[color ?? ""] ?? ""] ?? own;
  if (shape === "letter") return { art: "letter", ink };
  if (kind === "origami-drop") return { art: "fold", ink };
  return { art: shape in AVATAR_ART ? (shape as AvatarArt) : "fold", ink };
}

/** Naelao's mark: white wings on a dark tile. Also the Space bot's face. */
export function LogoTile({ size = 24 }: { size?: number }) {
  return (
    <span className="n-tile" aria-hidden="true" style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), color: "#fff" }}>
      <svg width={size * 0.76} height={size * 0.76} viewBox="0 0 100 100"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: our own drawings from avatar-art.ts, never anything a person typed.
        dangerouslySetInnerHTML={{ __html: AVATAR_ART.wings }}
      />
    </span>
  );
}

export type Presence = "working" | "you" | "idle";

export function BotTile({ id, name, avatarKey, space, size = 24, presence }: { id: string; name: string; avatarKey?: string | null | undefined; space?: boolean | undefined; size?: number; presence?: Presence | undefined }) {
  if (space) return <LogoTile size={size} />;
  const look = avatarLook(id, avatarKey);
  return (
    <span className="n-tile" aria-hidden="true" style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), color: look.ink, fontSize: size * 0.46 }}>
      {look.art === "letter" ? initialOf(name)
        : <svg width={size * 0.84} height={size * 0.84} viewBox="0 0 100 100"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: our own drawings from avatar-art.ts, never anything a person typed.
          dangerouslySetInnerHTML={{ __html: AVATAR_ART[look.art] }}
        />}
      {presence && presence !== "idle" && <i className={`n-presence ${presence}`} />}
    </span>
  );
}

export function ProjectTile({ id, size = 24 }: { id: string; size?: number }) {
  return (
    <span className="n-tile" aria-hidden="true" style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), color: TILE_INK[botColor(id).name] }}>
      <Icon name="folder" size={Math.round(size * 0.64)} />
    </span>
  );
}

/** Round letter avatar used in lists and chat rows. People are dark, bots take their colour. */
export function LetterAvatar({ name, color, size = 28 }: { name: string; color?: string | undefined; size?: number }) {
  return <span className="n-letter" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.46), background: color ?? "var(--tile)" }}>{initialOf(name)}</span>;
}

const ACCENT: Record<string, string> = { blue: "blue", sky: "blue", purple: "purple", teal: "teal", green: "green", orange: "orange", pink: "orange", yellow: "orange" };
/** A bot's colour everywhere outside its tile: the one of its avatar, else the one its id gives it. */
export function botAccent(id: string, key?: string | null): BotColor {
  const [, shape, color] = (key ?? "").split(":");
  return (shape && botColorByName(ACCENT[KEY_INK[color ?? ""] ?? ""])) || botColor(id);
}
