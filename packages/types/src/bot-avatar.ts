export const ORIGAMI_DROP_SHAPES = ["drop", "pebble", "flame", "cloud"] as const;
export const ORIGAMI_DROP_PALETTES = ["blue", "violet", "teal", "pink"] as const;
export type OrigamiDropKey =
  `origami-drop:${(typeof ORIGAMI_DROP_SHAPES)[number]}:${(typeof ORIGAMI_DROP_PALETTES)[number]}`;
export const ORIGAMI_DROP_KEYS: OrigamiDropKey[] = ORIGAMI_DROP_SHAPES.flatMap((shape) =>
  ORIGAMI_DROP_PALETTES.map((palette): OrigamiDropKey => `origami-drop:${shape}:${palette}`)
);

export function isOrigamiDropKey(key: unknown): key is OrigamiDropKey {
  return typeof key === "string" && (ORIGAMI_DROP_KEYS as readonly string[]).includes(key);
}

/** Exactly 16 choices: a random byte gives each variant equal probability. */
export function pickOrigamiDropKey(): OrigamiDropKey {
  const byte = crypto.getRandomValues(new Uint8Array(1))[0] ?? 0;
  return ORIGAMI_DROP_KEYS[byte % ORIGAMI_DROP_KEYS.length]!;
}

/** Non-mutating fallback for older bots, consistent on every surface and reload. */
export function resolveOrigamiDropKey(botId: string, chosen?: string | null): OrigamiDropKey {
  if (isOrigamiDropKey(chosen)) return chosen;
  let hash = 2166136261;
  for (let i = 0; i < botId.length; i++) hash = Math.imul(hash ^ botId.charCodeAt(i), 16777619);
  return ORIGAMI_DROP_KEYS[(hash >>> 0) % ORIGAMI_DROP_KEYS.length]!;
}

/** The ribbon collection: a drawn mark (or the bot's letter) in one of the brand colours. */
export const RIBBON_AVATAR_KEY = /^ribbon:[a-z]{2,16}:[a-z]{2,16}$/;

/** Every picture a bot may be given. New bots still get an Origami Drop key, which the app draws as its fold. */
export function isBotAvatarKey(key: unknown): key is string {
  return isOrigamiDropKey(key) || (typeof key === "string" && RIBBON_AVATAR_KEY.test(key));
}
