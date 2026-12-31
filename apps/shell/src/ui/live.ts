"use client";

// How a canvas tab hears that what it shows may have changed. The server pushes no such event, so the canvas counts up
// and every `useLoad` under it quietly reads again.

import * as React from "react";

export const LiveTick = React.createContext(0);
/** Counts the replies that did some work, for what has to be opened again to show it (a page a bot made). */
export const LiveWork = React.createContext(0);

const WHILE_REPLYING_MS = 5_000;
const IDLE_MS = 30_000;
/** A bot can still be writing something down just after its reply ends. */
const AFTER_REPLY_MS = 3_000;

export function useLiveTick({ replying, shown, onReplyEnd }: { replying: boolean; shown: boolean; onReplyEnd: () => void }): number {
  const [tick, bump] = React.useReducer((n: number) => n + 1, 0);
  const ended = React.useRef(onReplyEnd);
  ended.current = onReplyEnd;
  const visible = () => document.visibilityState !== "hidden";
  React.useEffect(() => {
    if (!shown) return;
    const timer = window.setInterval(() => { if (visible()) bump(); }, replying ? WHILE_REPLYING_MS : IDLE_MS);
    return () => window.clearInterval(timer);
  }, [replying, shown]);
  const onScreen = React.useRef(shown);
  onScreen.current = shown;
  React.useEffect(() => {
    const back = () => { if (visible() && onScreen.current) bump(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
  // Coming back to the canvas from the chat on a phone.
  const hidden = React.useRef(!shown);
  React.useEffect(() => { if (shown && hidden.current) bump(); hidden.current = !shown; }, [shown]);
  const was = React.useRef(replying);
  const later = React.useRef<number>();
  React.useEffect(() => {
    const before = was.current;
    was.current = replying;
    if (!before || replying) return;
    bump();
    ended.current();
    window.clearTimeout(later.current);
    later.current = window.setTimeout(bump, AFTER_REPLY_MS);
  }, [replying]);
  React.useEffect(() => () => window.clearTimeout(later.current), []);
  return tick;
}

/** Whether a fresh read says anything new. Unchanged data keeps the old object, so forms built on it are left alone. */
export function sameData(a: unknown, b: unknown): boolean {
  const plain = (_: string, value: unknown) => value instanceof Map || value instanceof Set ? [...value] : value;
  return JSON.stringify(a, plain) === JSON.stringify(b, plain);
}

/** A fresh first page laid over a list the person has paged further into. */
export function withOlder<T>(fresh: T[], shown: T[], key: (item: T) => string): T[] {
  const seen = new Set(fresh.map(key));
  return [...fresh, ...shown.filter((item) => !seen.has(key(item)))];
}
