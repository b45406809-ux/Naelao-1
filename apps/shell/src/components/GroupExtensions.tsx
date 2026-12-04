"use client";

import * as React from "react";
import {
  listGroupExtensions,
  listGroupLeaderboard,
  setGroupExtensionInstalled,
  type GroupExtensionCatalogItem,
  type GroupExtensionInstallation,
  type GroupLeaderboardEntry,
  type SessionCredentials,
} from "@/lib/api";
import { GroupTaskBoard } from "./GroupTaskBoard";

const TASK_BOARD_ID = "ext_group_task_board";
const LEADERBOARD_ID = "ext_group_leaderboard";

export function GroupExtensions({ spaceId, threadId, botId, hostBotId, acceptedPreset, session }: {
  spaceId: string;
  threadId: string;
  botId: string;
  hostBotId: string;
  acceptedPreset?: string | null;
  session: SessionCredentials;
}) {
  const [catalog, setCatalog] = React.useState<GroupExtensionCatalogItem[]>([]);
  const [installed, setInstalled] = React.useState<GroupExtensionInstallation[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [taskBoardOpen, setTaskBoardOpen] = React.useState(false);
  const [leaderboardOpen, setLeaderboardOpen] = React.useState(false);
  const [leaderboard, setLeaderboard] = React.useState<GroupLeaderboardEntry[]>([]);
  const [leaderboardLoading, setLeaderboardLoading] = React.useState(false);
  const [leaderboardError, setLeaderboardError] = React.useState<string | null>(null);
  const isHost = botId === hostBotId;
  const activeIds = new Set(installed.filter(item => item.status === "active").map(item => item.extension_id));

  const refresh = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await listGroupExtensions(spaceId, threadId, session);
      setCatalog(response.catalog);
      setInstalled(response.installed);
    } catch {
      setError("Couldn’t load this group’s extensions. Refresh to try again.");
    } finally {
      setLoading(false);
    }
  }, [spaceId, threadId, session]);

  React.useEffect(() => { void refresh(); }, [refresh]);

  const toggleExtension = async (extensionId: string) => {
    setBusy(extensionId);
    setError(null);
    try {
      await setGroupExtensionInstalled(spaceId, threadId, extensionId, !activeIds.has(extensionId), session);
      await refresh();
      if (extensionId === TASK_BOARD_ID && activeIds.has(extensionId)) setTaskBoardOpen(false);
      if (extensionId === LEADERBOARD_ID && activeIds.has(extensionId)) setLeaderboardOpen(false);
    } catch {
      setError("The server didn’t confirm that extension change. Refresh to check its current state.");
    } finally {
      setBusy(null);
    }
  };

  const loadLeaderboard = async () => {
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    try {
      setLeaderboard(await listGroupLeaderboard(spaceId, threadId, session));
    } catch {
      setLeaderboardError("Couldn’t load the group leaderboard. Refresh to try again.");
    } finally {
      setLeaderboardLoading(false);
    }
  };

  const showLeaderboard = async () => {
    if (leaderboardOpen) {
      setLeaderboardOpen(false);
      return;
    }
    setLeaderboardOpen(true);
    await loadLeaderboard();
  };

  const taskBoard = catalog.find(item => item.id === TASK_BOARD_ID);
  const leaderboardExtension = catalog.find(item => item.id === LEADERBOARD_ID);
  if (loading) return <div role="status" style={{ padding: "6px 12px", color: "var(--text3)", fontSize: 12 }}>Loading group extensions…</div>;

  return <>
    <div data-testid="group-extension-controls" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "4px 0" }}>
      {error && <span role="alert" style={{ color: "var(--danger, #d44)", fontSize: 12 }}>{error}</span>}
      {isHost && taskBoard && <button type="button" disabled={busy !== null}
        className={activeIds.has(TASK_BOARD_ID) ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm"}
        onClick={() => void toggleExtension(TASK_BOARD_ID)}>
        {busy === TASK_BOARD_ID ? "Saving…" : activeIds.has(TASK_BOARD_ID) ? "Remove task board" : "Install task board"}
      </button>}
      {activeIds.has(TASK_BOARD_ID) && <button type="button" className="btn btn-secondary btn-sm" aria-expanded={taskBoardOpen} onClick={() => setTaskBoardOpen(open => !open)}>
        {taskBoardOpen ? "Hide task board" : "Task board"}
      </button>}
      {isHost && leaderboardExtension && <button type="button" disabled={busy !== null}
        className={activeIds.has(LEADERBOARD_ID) ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm"}
        onClick={() => void toggleExtension(LEADERBOARD_ID)}>
        {busy === LEADERBOARD_ID ? "Saving…" : activeIds.has(LEADERBOARD_ID) ? "Remove leaderboard" : "Install leaderboard"}
      </button>}
      {activeIds.has(LEADERBOARD_ID) && <button type="button" className="btn btn-secondary btn-sm" aria-expanded={leaderboardOpen} onClick={() => void showLeaderboard()}>
        {leaderboardOpen ? "Hide leaderboard" : "Leaderboard"}
      </button>}
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refresh()} disabled={busy !== null}>Refresh extensions</button>
    </div>
    {taskBoardOpen && activeIds.has(TASK_BOARD_ID) && <GroupTaskBoard spaceId={spaceId} threadId={threadId} botId={botId}
      hostBotId={hostBotId} acceptedPreset={acceptedPreset ?? null} session={session} />}
    {leaderboardOpen && activeIds.has(LEADERBOARD_ID) && <section aria-labelledby="group-leaderboard-title" data-testid="group-leaderboard"
      style={{ borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)", padding: "12px 16px", background: "var(--surface)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <h2 id="group-leaderboard-title" style={{ fontSize: 15, margin: 0 }}>Group leaderboard</h2>
        <button type="button" className="btn btn-secondary btn-sm" disabled={leaderboardLoading} onClick={() => void loadLeaderboard()}>{leaderboardLoading ? "Loading…" : "Refresh"}</button>
      </div>
      {leaderboardError && <p role="alert" style={{ color: "var(--danger, #d44)", fontSize: 12 }}>{leaderboardError}</p>}
      {leaderboardLoading ? <p role="status" style={{ fontSize: 13 }}>Loading scores…</p>
        : leaderboard.length === 0 ? <p style={{ fontSize: 13, color: "var(--text3)" }}>No accepted tasks yet.</p>
          : <ol style={{ display: "grid", gap: 6, paddingLeft: 24 }}>
            {leaderboard.map(entry => <li key={entry.bot_id}>{entry.bot_name} — {entry.accepted_tasks} accepted task{entry.accepted_tasks === 1 ? "" : "s"}</li>)}
          </ol>}
      <p style={{ fontSize: 11, color: "var(--text3)" }}>Scores count only tasks accepted by the host.</p>
    </section>}
  </>;
}
