/** Live plan UI bot identity colours. A bot keeps the same colour everywhere (sidebar avatar,
 *  canvas tint, plan steps). Until bots store a chosen colour, derive one from the id. */
export const BOT_COLORS = [
  { name: "blue", hex: "#2147C9", rgb: "33,71,201" },
  { name: "green", hex: "#1F6B3A", rgb: "31,107,58" },
  { name: "purple", hex: "#6B3FC4", rgb: "107,63,196" },
  { name: "orange", hex: "#C2551A", rgb: "194,85,26" },
  { name: "teal", hex: "#0E7C86", rgb: "14,124,134" },
] as const;

export type BotColor = (typeof BOT_COLORS)[number];

export function botColor(id: string | null | undefined): BotColor {
  let hash = 0;
  for (const char of id ?? "") hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return BOT_COLORS[hash % BOT_COLORS.length] ?? BOT_COLORS[0];
}

export function botColorByName(
  name: string | null | undefined
): BotColor | undefined {
  return BOT_COLORS.find((color) => color.name === name);
}

export function initialOf(name: string | null | undefined): string {
  const trimmed = (name ?? "").trim();
  return (trimmed[0] ?? "?").toUpperCase();
}
