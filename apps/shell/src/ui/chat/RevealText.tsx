"use client";

import * as React from "react";
import { Markdown } from "./Markdown";

/** Shows new text a little at a time. A longer version of the same text carries on; other text starts again. */
export function RevealText({
  text,
  animate,
  revealFrom,
  markdown,
  onAction,
}: {
  text: string;
  animate?: boolean | undefined;
  markdown?: boolean | undefined;
  onAction?: (widgetId: string, value: unknown) => void;
  /** Text the person already watched appear in the live row, so a finished message does not type it again. */
  revealFrom?: string | undefined;
}) {
  const [shown, setShown] = React.useState(() => {
    if (!animate) return text;
    return revealFrom && text.startsWith(revealFrom) ? revealFrom : "";
  });

  React.useEffect(() => {
    if (!animate) {
      setShown(text);
      return;
    }
    let i = text.startsWith(shown) ? shown.length : 0;
    if (i === 0) setShown("");
    if (i >= text.length) return; // already fully shown (e.g. a re-render with the same text)
    // Cap the reveal at ~120 ticks regardless of length, so a long answer doesn't take forever.
    const perTick = Math.max(2, Math.ceil(text.length / 120));
    const id = setInterval(() => {
      i = Math.min(text.length, i + perTick);
      setShown(text.slice(0, i));
      if (i >= text.length) clearInterval(id);
    }, 16);
    return () => clearInterval(id);
    // `shown` deliberately excluded — it's read once per `text` change to find the reveal's
    // starting point, not a dependency the effect should restart on (that would fight its own
    // setState calls).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, animate]);

  return markdown ? <Markdown text={shown} {...(onAction ? { onAction } : {})} /> : <>{shown}</>;
}

