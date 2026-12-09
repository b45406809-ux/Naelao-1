import { botColor, botInitials } from "@/lib/botAvatar";
import * as React from "react";

export const ORIGAMI_DROP_VARIANTS = [
  {
    key: "drop",
    label: "Origami drop",
    description: "The chosen paper drop, folded along one crease.",
    path: "M50 12C58 28 84 40 84 60A34 28 0 0 1 16 60C16 40 42 28 50 12Z",
    fold: "M50 14L27 88",
    shade: ["50,6 100,6 100,100 24,100", "50,6 24,100 0,100 0,6"],
    eyes: [33, 59, 37, 63, 10, 52],
  },
  {
    key: "pebble",
    label: "Folded pebble",
    description:
      "A soft pebble with a folded-down flap across the top; the roundest and calmest shape.",
    path: "M50 20C74 20 85 36 85 56S72 84 50 84 15 76 15 56 26 20 50 20Z",
    fold: "M10 39L90 29",
    shade: ["-20,40 120,28 120,-20 -20,-20", "-20,40 120,28 120,120 -20,120"],
    eyes: [33, 59, 37, 63, 10, 46],
  },
  {
    key: "flame",
    label: "Folded flame",
    description:
      "A paper flame folded down the middle, with a notch at the tip; livelier and more energetic.",
    path: "M52 10C58 26 78 38 78 60A28 26 0 0 1 22 60C22 46 32 38 40 30 42 40 46 44 50 44 52 32 50 20 52 10Z",
    fold: "M52 12L47 84",
    shade: ["54,-4 120,-4 120,110 46,110", "54,-4 46,110 -20,110 -20,-4"],
    eyes: [34, 58, 38, 62, 8, 52],
  },
  {
    key: "cloud",
    label: "Folded cloud",
    description:
      "A puffy paper cloud with a single vertical fold; the softest and friendliest shape.",
    path: "M30 80A17 17 0 0 1 26 48A20 20 0 0 1 58 34A18 18 0 0 1 82 54A15 15 0 0 1 72 80Z",
    fold: "M56 32L46 80",
    shade: ["58,0 120,0 120,110 44,110", "58,0 44,110 -20,110 -20,0"],
    eyes: [34, 58, 38, 62, 8, 50],
  },
] as const;
export const ORIGAMI_DROP_COLORS = [
  { key: "blue", label: "Blue", color: "#2F55E8" },
  { key: "violet", label: "Violet", color: "#7B4DEB" },
  { key: "teal", label: "Teal", color: "#0FA39A" },
  { key: "pink", label: "Pink", color: "#E04A82" },
] as const;
export type OrigamiDropKey =
  `origami-drop:${(typeof ORIGAMI_DROP_VARIANTS)[number]["key"]}:${(typeof ORIGAMI_DROP_COLORS)[number]["key"]}`;
export const ORIGAMI_DROP_KEYS: OrigamiDropKey[] =
  ORIGAMI_DROP_VARIANTS.flatMap((v) =>
    ORIGAMI_DROP_COLORS.map(
      (c) => `origami-drop:${v.key}:${c.key}` as OrigamiDropKey
    )
  );
export function isOrigamiDropKey(key: unknown): key is OrigamiDropKey {
  return (
    typeof key === "string" && (ORIGAMI_DROP_KEYS as string[]).includes(key)
  );
}

export function OrigamiDropAvatar({
  id,
  name,
  avatarKey,
  size = 36,
}: { id: string; name: string; avatarKey?: string | null; size?: number }) {
  const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, "-");
  if (!isOrigamiDropKey(avatarKey))
    return (
      <span
        aria-hidden="true"
        title={name}
        style={{
          width: size,
          height: size,
          borderRadius: 12,
          background: botColor(id),
          color: "white",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontWeight: 700,
          fontSize: Math.max(9, Math.round(size * 0.38)),
          flexShrink: 0,
        }}
      >
        {botInitials(name)}
      </span>
    );
  const [, variantKey, colorKey] = avatarKey.split(":");
  const v =
    ORIGAMI_DROP_VARIANTS.find((x) => x.key === variantKey) ??
    ORIGAMI_DROP_VARIANTS[0];
  const c =
    ORIGAMI_DROP_COLORS.find((x) => x.key === colorKey) ??
    ORIGAMI_DROP_COLORS[0];
  const [x1, x2, cx1, cx2, angle, eyeY] = v.eyes;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ flexShrink: 0 }}
    >
      <style>
        {
          "@keyframes naelao-drop-bob{0%,100%{transform:translateY(1.5px)}50%{transform:translateY(-2px)}}@keyframes naelao-drop-blink{0%,44%,52%,100%{transform:scaleY(1)}48%{transform:scaleY(.12)}}.naelao-drop-bob{animation:naelao-drop-bob 3s ease-in-out infinite}.naelao-drop-blink{transform-box:fill-box;transform-origin:center;animation:naelao-drop-blink 3.4s linear infinite}@media(prefers-reduced-motion:reduce){.naelao-drop-bob,.naelao-drop-blink{animation:none!important}}"
        }
      </style>
      <defs>
        <radialGradient id={`gl-${uid}`} cx=".3" cy=".15" r="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".32" />
          <stop offset=".55" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".2" />
        </radialGradient>
        <clipPath id={`cp-${uid}`}>
          <path d={v.path} />
        </clipPath>
      </defs>
      <rect width="100" height="100" rx="28" fill="#14121C" />
      <rect
        width="100"
        height="100"
        rx="28"
        fill={`url(#gl-${uid})`}
        opacity=".5"
      />
      <g className="naelao-drop-bob">
        <path d={v.path} fill={c.color} />
        <g clipPath={`url(#cp-${uid})`}>
          <polygon
            points={v.shade[0]}
            fill="#fff"
            opacity={variantKey === "pebble" ? ".22" : ".2"}
          />
          <polygon
            points={v.shade[1]}
            fill="#000"
            opacity={variantKey === "pebble" ? ".1" : ".12"}
          />
        </g>
        <path
          d={v.fold}
          clipPath={variantKey === "pebble" ? `url(#cp-${uid})` : undefined}
          stroke="#fff"
          strokeOpacity=".55"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <g transform={`rotate(-${angle} ${cx1} ${eyeY + 9})`}>
          <rect
            className="naelao-drop-blink"
            x={x1}
            y={eyeY}
            width="8"
            height="18"
            rx="4"
            fill="#14121C"
          />
        </g>
        <g transform={`rotate(${angle} ${cx2} ${eyeY + 9})`}>
          <rect
            className="naelao-drop-blink"
            x={x2}
            y={eyeY}
            width="8"
            height="18"
            rx="4"
            fill="#14121C"
          />
        </g>
      </g>
    </svg>
  );
}

export function OrigamiDropPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: string | null | undefined;
  onChange: (key: OrigamiDropKey) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset
      disabled={disabled}
      aria-label="Bot avatar"
      style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
    >
      <legend style={{ fontWeight: 650, marginBottom: 8 }}>Bot avatar</legend>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(112px, 1fr))",
          gap: 8,
        }}
      >
        {ORIGAMI_DROP_VARIANTS.flatMap((variant) =>
          ORIGAMI_DROP_COLORS.map((color) => {
            const key =
              `origami-drop:${variant.key}:${color.key}` as OrigamiDropKey;
            return (
              <label
                key={key}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: 8,
                  border: "1px solid var(--border, #d1d5db)",
                  borderRadius: 10,
                  cursor: disabled ? "default" : "pointer",
                }}
              >
                <input
                  type="radio"
                  name="bot-avatar"
                  value={key}
                  checked={value === key}
                  onChange={() => onChange(key)}
                  aria-label={`${variant.label}, ${color.label}`}
                />
                <OrigamiDropAvatar
                  id={key}
                  name={variant.label}
                  avatarKey={key}
                  size={38}
                />
                <span style={{ fontSize: 12 }}>
                  {variant.label}
                  <br />
                  <span style={{ color: "var(--muted, #666)" }}>
                    {color.label}
                  </span>
                </span>
              </label>
            );
          })
        )}
      </div>
    </fieldset>
  );
}
