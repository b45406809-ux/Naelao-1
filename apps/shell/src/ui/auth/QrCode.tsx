"use client";

import * as React from "react";
import { encodeQr } from "./qr";

const QUIET = 4;

/** Dark on light in both themes, or phones cannot read it. Draws nothing when the text is too long: show the link beside it. */
export function QrCode({ value, label, size = 200 }: { value: string; label: string; size?: number }) {
  const code = React.useMemo(() => {
    try {
      const grid = encodeQr(value);
      const path = grid.flatMap((row, y) => row.flatMap((dark, x) => dark ? [`M${x + QUIET} ${y + QUIET}h1v1h-1z`] : [])).join("");
      return { path, side: grid.length + QUIET * 2 };
    } catch { return null; }
  }, [value]);
  if (!code) return null;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${code.side} ${code.side}`} shapeRendering="crispEdges" role="img" aria-label={label} style={{ maxWidth: "100%", borderRadius: 18, border: "1px solid var(--line)" }}>
      <rect width={code.side} height={code.side} fill="var(--qr-bg)" />
      <path d={code.path} fill="var(--qr-ink)" />
    </svg>);
}
