// Which past run the Replay tab shows. Set by the button under a reply or on an activity log line.
import * as React from "react";

export interface ReplayTarget { spaceId: string; chatId: string; runId: string }

let target: ReplayTarget | null = null;
const listeners = new Set<() => void>();
export function setReplayTarget(next: ReplayTarget): void {
  target = next;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useReplayTarget = () => React.useSyncExternalStore(subscribe, () => target, () => null);
