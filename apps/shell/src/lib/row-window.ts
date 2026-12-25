"use client";

// D04.M2.2: a long chat keeps only a window of its loaded rows in the page. Scrolling to either end of
// the window slides it, holding the row the person was looking at where it was.

import * as React from "react";

export const ROW_WINDOW = 24;
const STEP = 12;
const EDGE_PX = 240;

/** The rows shown when `hidden` of the newest ones are scrolled past. */
export function rowWindow(total: number, hidden: number, size = ROW_WINDOW): { start: number; end: number; hidden: number } {
  const clamped = Math.max(0, Math.min(hidden, total - size));
  const end = total - clamped;
  return { start: Math.max(0, end - size), end, hidden: clamped };
}

/**
 * `latest` names the newest message: when it changes, the window returns to the newest rows. `slice` is a
 * call rather than a hook argument because the rows are only known after the component's early returns.
 */
export function useRowWindow(listRef: React.RefObject<HTMLElement | null>, latest: string) {
  const [state, setState] = React.useState({ hidden: 0, latest });
  const hidden = state.latest === latest ? state.hidden : 0;
  const total = React.useRef(0);
  const anchor = React.useRef<{ row: Element; top: number } | null>(null);
  const now = React.useRef({ hidden, latest });
  now.current = { hidden, latest };

  // After a slide, put the held row back where it was.
  React.useLayoutEffect(() => {
    const held = anchor.current;
    anchor.current = null;
    if (held?.row.isConnected && listRef.current) listRef.current.scrollTop += held.row.getBoundingClientRect().top - held.top;
  });

  React.useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let last = list.scrollTop;
    const onScroll = () => {
      // Only the way the list is moving counts: the scroll to the newest message starts at the top, and
      // must not slide the window back on its way down.
      const up = list.scrollTop < last, down = list.scrollTop > last;
      last = list.scrollTop;
      const { hidden, latest } = now.current;
      const view = rowWindow(total.current, hidden);
      const older = up && view.start > 0 && list.scrollTop < EDGE_PX;
      const newer = down && view.hidden > 0 && list.scrollHeight - list.scrollTop - list.clientHeight < EDGE_PX;
      if ((!older && !newer) || anchor.current) return;
      const top = list.getBoundingClientRect().top;
      const row = [...list.children].find((child) => child.id && child.getBoundingClientRect().bottom > top);
      anchor.current = row ? { row, top: row.getBoundingClientRect().top } : null;
      setState({ hidden: rowWindow(total.current, view.hidden + (older ? STEP : -STEP)).hidden, latest });
    };
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => list.removeEventListener("scroll", onScroll);
  });

  const slice = <T,>(rows: T[]): { rows: T[]; atStart: boolean } => {
    total.current = rows.length;
    const view = rowWindow(rows.length, hidden);
    return { rows: rows.slice(view.start, view.end), atStart: view.start === 0 };
  };
  /** Brings the row at `index` into the window. */
  const reveal = (index: number) => setState({ hidden: rowWindow(total.current, total.current - index - ROW_WINDOW / 2).hidden, latest });

  return { slice, reveal };
}
