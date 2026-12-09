import * as React from "react";

/** Naelao's blue Origami Folded Cloud mark, matching the existing Origami Drop asset. */
export function NaelaoBrandMark({ size = 32 }: { size?: number }) {
  const id = React.useId().replace(/[^a-zA-Z0-9_-]/g, "-");
  const path =
    "M30 80A17 17 0 0 1 26 48A20 20 0 0 1 58 34A18 18 0 0 1 82 54A15 15 0 0 1 72 80Z";
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ display: "block", flexShrink: 0 }}
    >
      <style>
        {
          "@keyframes naelao-brand-bob{0%,100%{transform:translateY(1.5px)}50%{transform:translateY(-2px)}}@keyframes naelao-brand-blink{0%,44%,52%,100%{transform:scaleY(1)}48%{transform:scaleY(.12)}}.naelao-brand-bob{animation:naelao-brand-bob 3s ease-in-out infinite}.naelao-brand-blink{transform-box:fill-box;transform-origin:center;animation:naelao-brand-blink 3.4s linear infinite}@media(prefers-reduced-motion:reduce){.naelao-brand-bob,.naelao-brand-blink{animation:none!important}}"
        }
      </style>
      <defs>
        <radialGradient id={`naelao-brand-gl-${id}`} cx=".3" cy=".15" r="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".32" />
          <stop offset=".55" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".2" />
        </radialGradient>
        <clipPath id={`naelao-brand-cp-${id}`}>
          <path d={path} />
        </clipPath>
      </defs>
      <rect width="100" height="100" rx="28" fill="#14121C" />
      <rect
        width="100"
        height="100"
        rx="28"
        fill={`url(#naelao-brand-gl-${id})`}
        opacity=".5"
      />
      <g className="naelao-brand-bob">
        <path d={path} fill="#2F55E8" />
        <g clipPath={`url(#naelao-brand-cp-${id})`}>
          <polygon
            points="58,0 120,0 120,110 44,110"
            fill="#fff"
            opacity=".2"
          />
          <polygon
            points="58,0 44,110 -20,110 -20,0"
            fill="#000"
            opacity=".12"
          />
        </g>
        <path
          d="M56 32L46 80"
          stroke="#fff"
          strokeOpacity=".55"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <g transform="rotate(-8 38 59)">
          <rect
            className="naelao-brand-blink"
            x="34"
            y="50"
            width="8"
            height="18"
            rx="4"
            fill="#14121C"
          />
        </g>
        <g transform="rotate(8 62 59)">
          <rect
            className="naelao-brand-blink"
            x="58"
            y="50"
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

export function NaelaoBrand({
  wordmark = "Naelao",
  size = 32,
  className,
}: { wordmark?: string; size?: number; className?: string }) {
  return (
    <span
      className={className}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 9,
        minWidth: 0,
      }}
    >
      <NaelaoBrandMark size={size} />
      {wordmark ? (
        <span className="naelao-brand-wordmark">{wordmark}</span>
      ) : null}
    </span>
  );
}

/** Full-screen shell boot/route fallback. The visual label stays iconographic while assistive
 * technology receives a concise status; the bar is indeterminate because no percentage exists. */
export function NaelaoLoadingSplash() {
  return (
    <main className="naelao-loading-splash">
      <NaelaoBrand size={48} wordmark="Naelao" />
      <div className="naelao-loading-progress" aria-hidden="true">
        <span />
      </div>
      <span className="naelao-sr-only" role="status" aria-live="polite">Loading Naelao</span>
    </main>
  );
}
