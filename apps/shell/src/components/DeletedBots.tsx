"use client";

import * as React from "react";
import { listDeletedBots, restoreDeletedBot, type DeletedBot, type SessionCredentials } from "@/lib/api";

/** D03.M2.5: bots deleted in the last 30 days that this person can restore. Renders nothing when there are none. */
export function DeletedBots({ spaceId, session, onRestored }: { spaceId: string; session: SessionCredentials | null; onRestored: () => void }) {
  const [bots, setBots] = React.useState<DeletedBot[]>([]);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const load = React.useCallback(() => {
    if (!session || !spaceId) return;
    listDeletedBots(spaceId, session).then(setBots).catch(() => setBots([]));
  }, [spaceId, session]);
  React.useEffect(() => { load(); }, [load]);
  if (!session || bots.length === 0) return null;
  async function restore(botId: string) {
    setBusy(botId);
    setFailed(false);
    try {
      await restoreDeletedBot(spaceId, botId, session!);
      load();
      onRestored();
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }
  return (
    <section aria-label="Recently deleted bots" className="lp-bx-card lp-bx-sub">
      <h3>Recently deleted</h3>
      {failed && <p role="alert" className="lp-bx-muted">That bot couldn&apos;t be restored. Try again.</p>}
      {bots.map((bot) => <div key={bot.id} className="lp-bx-line">
        <span><strong>{bot.name}</strong> · files erased {new Date(bot.restorable_until).toLocaleDateString()}</span>
        <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={busy !== null} onClick={() => void restore(bot.id)}>{busy === bot.id ? "Restoring…" : "Restore"}</button>
      </div>)}
    </section>
  );
}
