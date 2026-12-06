import * as React from "react";

/** Icon set for the Live plan UI: 18×18 stroke icons matching the design canvas. */
const PATHS = {
  grid: (
    <>
      <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1.5" />
      <rect x="10" y="2.5" width="5.5" height="5.5" rx="1.5" />
      <rect x="2.5" y="10" width="5.5" height="5.5" rx="1.5" />
      <rect x="10" y="10" width="5.5" height="5.5" rx="1.5" />
    </>
  ),
  bot: (
    <>
      <rect x="3" y="5" width="12" height="10" rx="3" />
      <path d="M9 2.5V5M6.5 10h.01M11.5 10h.01" />
    </>
  ),
  compass: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M11.5 6.5l-1.5 3.5-3.5 1.5 1.5-3.5z" />
    </>
  ),
  check: <path d="M3.5 9.5l3.5 3.5 7.5-8" />,
  chat: (
    <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5v6a1.5 1.5 0 0 1-1.5 1.5H8l-3.5 3v-3A1.5 1.5 0 0 1 3 10.5z" />
  ),
  plus: <path d="M9 4v10M4 9h10" />,
  search: (
    <>
      <circle cx="8" cy="8" r="4.5" />
      <path d="M11.5 11.5L15 15" />
    </>
  ),
  book: (
    <path d="M3 3.5h4.5A1.5 1.5 0 0 1 9 5v10a1.5 1.5 0 0 0-1.5-1.5H3zM15 3.5h-4.5A1.5 1.5 0 0 0 9 5v10a1.5 1.5 0 0 1 1.5-1.5H15z" />
  ),
  plug: (
    <path d="M6.5 2.5v3M11.5 2.5v3M4.5 5.5h9v3a4.5 4.5 0 0 1-9 0zM9 13v2.5" />
  ),
  flow: (
    <>
      <circle cx="4.5" cy="4.5" r="2" />
      <circle cx="13.5" cy="13.5" r="2" />
      <path d="M6.5 4.5h3a2 2 0 0 1 2 2v5" />
    </>
  ),
  chart: <path d="M3 15V9M7.5 15V4M12 15v-4M16 15V7" />,
  gauge: (
    <>
      <path d="M3 13a6 6 0 1 1 12 0" />
      <path d="M9 13l3-4" />
    </>
  ),
  gear: (
    <>
      <circle cx="9" cy="9" r="2.5" />
      <path d="M9 2.5v2M9 13.5v2M2.5 9h2M13.5 9h2M4.4 4.4l1.4 1.4M12.2 12.2l1.4 1.4M4.4 13.6l1.4-1.4M12.2 5.8l1.4-1.4" />
    </>
  ),
  clock: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M9 5.5V9l2.5 1.5" />
    </>
  ),
  bell: (
    <>
      <path d="M5 12.5V8a4 4 0 0 1 8 0v4.5l1.5 1.5h-11z" />
      <path d="M7.5 15.5h3" />
    </>
  ),
  folder: (
    <path d="M2.5 5A1.5 1.5 0 0 1 4 3.5h3l1.5 2H14A1.5 1.5 0 0 1 15.5 7v6.5A1.5 1.5 0 0 1 14 15H4a1.5 1.5 0 0 1-1.5-1.5z" />
  ),
  panel: (
    <>
      <rect x="2.5" y="3" width="13" height="12" rx="2.5" />
      <path d="M7 3v12" />
    </>
  ),
  menu: <path d="M3 5h12M3 9h12M3 13h8" />,
  chevron: <path d="M5 7l4 4 4-4" />,
  chevronRight: <path d="M7 5l4 4-4 4" />,
  arrow: <path d="M4 9h10M10 5l4 4-4 4" />,
  close: <path d="M5 5l8 8M13 5l-8 8" />,
  spaces: (
    <>
      <rect x="2.5" y="2.5" width="13" height="13" rx="3" />
      <path d="M2.5 8h13M8 8v7.5" />
    </>
  ),
  card: (
    <>
      <rect x="2.5" y="4" width="13" height="10" rx="2" />
      <path d="M2.5 7.5h13" />
    </>
  ),
} as const;

export type LiveIconName = keyof typeof PATHS;

export function LiveIcon({
  name,
  size = 18,
  className,
}: { name: LiveIconName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      aria-hidden="true"
      className={className}
      style={{ flex: "none" }}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {PATHS[name]}
      </g>
    </svg>
  );
}
