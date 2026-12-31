// While a person decides on a part of a document, bots and other people are kept off it.

import * as React from "react";
import { documentClauseNodeId } from "@naelao/agent-sdk";
import { updateDocumentNodeLease, type SessionCredentials } from "@/lib/api";
import { t } from "@/lib/i18n/screens/content";

/** What to say when a part could not be held. A lock that is simply unavailable is not the person's problem: the save is checked again. */
export const lockWords = (cause: unknown): string | null =>
  (cause as { status?: number } | null)?.status === 409 ? t("content.file.taken") : null;

const RENEW_MS = 8_000;
/** Holds the parts a person has decided on until they hand them to the bot or leave. Only a bot's own files can be held. */
export function usePartLocks({ spaceId, session, botId, path }: { spaceId: string; session: SessionCredentials; botId?: string | undefined; path: string }) {
  const held = React.useRef(new Map<number, number>());
  const [taken, setTaken] = React.useState<Record<number, string>>({});
  const call = React.useCallback((index: number, operation: "claim" | "renew" | "release") =>
    updateDocumentNodeLease(spaceId, botId!, documentClauseNodeId(path, index), operation, session), [spaceId, botId, path, session]);
  const hold = React.useCallback((index: number) => {
    if (!botId || held.current.has(index)) return;
    held.current.set(index, 0);
    call(index, "claim").then(() => {
      // Let go while the answer was on its way: give it back.
      if (!held.current.has(index)) { void call(index, "release").catch(() => undefined); return; }
      held.current.set(index, window.setInterval(() => void call(index, "renew").catch(() => undefined), RENEW_MS));
      setTaken((now) => { const { [index]: _gone, ...rest } = now; return rest; });
    }).catch((cause) => { held.current.delete(index); const words = lockWords(cause); if (words) setTaken((now) => ({ ...now, [index]: words })); });
  }, [botId, call]);
  const release = React.useCallback(async () => {
    const mine = [...held.current];
    held.current.clear();
    await Promise.all(mine.map(([index, timer]) => { if (!timer) return undefined; window.clearInterval(timer); return call(index, "release").catch(() => undefined); }));
  }, [call]);
  React.useEffect(() => () => void release(), [release]);
  return { hold, release, taken };
}
