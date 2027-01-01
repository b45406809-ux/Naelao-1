"use client";

import * as React from "react";
import { activateSpaceTemplate, type SessionCredentials } from "@/lib/api";
import { notifyBotListChanged } from "@/lib/bot-list-events";
import { roleAtLeast } from "@/lib/roles";
import { plainError, useFeedback } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { STARTERS } from "./starters";

export const isStarter = (id: string | null | undefined) => STARTERS.some((starter) => starter.id === id);

const running = new Map<string, Promise<void>>();

/** Installs a starter in a Space. A second ask while one is running joins it. A deploy can fail a call, so it tries three times. */
export function installStarter(spaceId: string, starterId: string, session: SessionCredentials): Promise<void> {
  const key = `${spaceId}:${starterId}`;
  let job = running.get(key);
  if (!job) {
    job = (async () => {
      for (let attempt = 1; ; attempt++) {
        try { await activateSpaceTemplate(spaceId, starterId, session); break; }
        catch (cause) { if (attempt >= 3) throw cause; await new Promise((done) => setTimeout(done, attempt * 2_000)); }
      }
      notifyBotListChanged({ spaceId, viewerId: session.endUserId });
    })().finally(() => running.delete(key));
    running.set(key, job);
  }
  return job;
}

/** The starter picked when the Space was made is installed as soon as the Space is ready. */
export function useStarterInstall(): void {
  const { space, session, reloadSpaces } = useShell();
  const { say } = useFeedback();
  const pending = space?.space_status === "active" && roleAtLeast(space.role, "admin") && isStarter(space.pending_blueprint_id) ? space.pending_blueprint_id! : null;
  const spaceId = space?.id;
  React.useEffect(() => {
    if (!spaceId || !pending) return;
    installStarter(spaceId, pending, session).then(reloadSpaces, (cause) => say(plainError(cause)));
  // A new session token or callback must not start a second install.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId, pending]);
}
