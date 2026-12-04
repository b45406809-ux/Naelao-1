"use client";

import * as React from "react";
import {
  createGroupBoardTask,
  listGroupBoardTasks,
  actOnGroupBoardTask,
  type GroupBoardTask,
  type SessionCredentials,
} from "@/lib/api";

export function GroupTaskBoard({ spaceId, threadId, botId, hostBotId, acceptedPreset, session }: {
  spaceId: string;
  threadId: string;
  botId: string;
  hostBotId: string;
  acceptedPreset?: string | null;
  session: SessionCredentials;
}) {
  const [tasks, setTasks] = React.useState<GroupBoardTask[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [submission, setSubmission] = React.useState<Record<string, string>>({});
  const isHost = botId === hostBotId;
  const readOnly = !isHost && acceptedPreset === "read_only";
  const canMutate = isHost || ["shared_files", "edit_named_target", "full"].includes(acceptedPreset ?? "");

  const refresh = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setTasks(await listGroupBoardTasks(spaceId, threadId, botId, session));
    } catch {
      setError("Couldn’t load the shared task board. Refresh to try again.");
    } finally {
      setLoading(false);
    }
  }, [spaceId, threadId, botId, session]);

  React.useEffect(() => { void refresh(); }, [refresh]);

  async function runAction(key: string, action: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      const code = typeof cause === "object" && cause && "errorCode" in cause ? String(cause.errorCode) : "";
      setError(code === "group_board_read_only"
        ? "Your bot’s accepted group access is read-only."
        : "The server didn’t confirm that board action. Refresh to check the current state before retrying.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="group-task-board-title" data-testid="group-task-board"
      style={{ borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)", padding: "12px 16px", background: "var(--surface)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 id="group-task-board-title" style={{ fontSize: 15, margin: 0 }}>Shared task board</h2>
          <p style={{ fontSize: 12, color: "var(--text3)", margin: "4px 0 0" }}>
            {readOnly ? "Your bot’s accepted group access is read-only." : !canMutate ? "Your bot can view tasks but has no accepted group access to change the board." : "Tasks are shared with this group’s bots."}
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refresh()} disabled={loading || busy !== null}>Refresh</button>
      </div>
      {error && <p role="alert" style={{ color: "var(--danger, #d44)", fontSize: 12 }}>{error}</p>}
      {isHost && <form onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim() || busy) return;
        void runAction("create", async () => {
          await createGroupBoardTask(spaceId, threadId, botId, { title, description }, session);
          setTitle(""); setDescription("");
        });
      }} style={{ display: "grid", gap: 8, marginTop: 12 }}>
        <label style={{ display: "grid", gap: 4, fontSize: 12 }}>New task
          <input aria-label="Task title" value={title} maxLength={160} required onChange={(event) => setTitle(event.target.value)} placeholder="What needs to be done?" />
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 12 }}>Details
          <textarea aria-label="Task details" value={description} maxLength={4000} rows={2} onChange={(event) => setDescription(event.target.value)} placeholder="Add context for the group (optional)" />
        </label>
        <div><button type="submit" className="btn btn-primary btn-sm" disabled={!title.trim() || busy !== null}>{busy === "create" ? "Creating…" : "Add task"}</button></div>
      </form>}
      {loading ? <p role="status" style={{ fontSize: 13 }}>Loading tasks…</p>
        : tasks.length === 0 ? <p style={{ fontSize: 13, color: "var(--text3)" }}>No shared tasks yet.</p>
        : <ul style={{ listStyle: "none", padding: 0, margin: "12px 0 0", display: "grid", gap: 10 }}>
          {tasks.map((task: GroupBoardTask) => {
            const key = (action: string) => `${task.task_id}:${action}`;
            return <li key={task.task_id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12, display: "grid", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <strong>{task.title}</strong><span style={{ fontSize: 12, color: "var(--text3)" }}>{task.status.replaceAll("_", " ")}</span>
              </div>
              {task.description && <p style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 13 }}>{task.description}</p>}
              {task.submission && <div style={{ fontSize: 13 }}><strong>Submission</strong><p style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>{task.submission}</p></div>}
              {task.review_notes && <p style={{ margin: 0, fontSize: 12, color: "var(--text2)" }}>Review: {task.review_notes}</p>}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {!isHost && canMutate && (task.status === "open" || task.status === "revision_requested") && <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => void runAction(key("claim"), () => actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, "claim", {}, session))}>{busy === key("claim") ? "Claiming…" : "Claim task"}</button>}
                {!isHost && canMutate && task.status === "claimed" && task.claimed_by_bot_id === botId && <>
                  <label style={{ display: "grid", gap: 4, flex: "1 1 240px", fontSize: 12 }}>Your submission
                    <textarea aria-label={`Submission for ${task.title}`} rows={2} maxLength={8000} value={submission[task.task_id] ?? ""} onChange={(event) => setSubmission((current) => ({ ...current, [task.task_id]: event.target.value }))} />
                  </label>
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || !submission[task.task_id]?.trim()} onClick={() => void runAction(key("submit"), async () => { await actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, "submit", { content: submission[task.task_id] ?? "" }, session); setSubmission((current) => ({ ...current, [task.task_id]: "" })); })}>{busy === key("submit") ? "Submitting…" : "Submit"}</button>
                </>}
                {isHost && task.status === "submitted" && <>
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void runAction(key("accept"), () => actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, "review", { decision: "accepted" }, session))}>Accept</button>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => void runAction(key("revision"), () => actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, "review", { decision: "revision_requested", notes: "Please revise and resubmit." }, session))}>Request revision</button>
                  <button type="button" className="btn btn-danger btn-sm" disabled={busy !== null} onClick={() => void runAction(key("reject"), () => actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, "review", { decision: "rejected" }, session))}>Reject</button>
                </>}
                {canMutate && task.status === "accepted" && <>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => void runAction(key("approve"), () => actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, "vote", { vote: "approve" }, session))}>Approve</button>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => void runAction(key("reject-vote"), () => actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, "vote", { vote: "reject" }, session))}>Vote to reject</button>
                </>}
              </div>
              {task.votes && task.votes.length > 0 && <span style={{ fontSize: 11, color: "var(--text3)" }}>{task.votes.length} vote{task.votes.length === 1 ? "" : "s"} recorded</span>}
            </li>;
          })}
        </ul>}
    </section>
  );
}
