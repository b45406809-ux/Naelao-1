"use client";

/**
 * Group chat task board (LPGroup "Task board"): TO DO / DOING / DONE lanes of bot-tagged rows.
 * A row opens in place for its details and the actions this viewer's bot may take. The host adds
 * tasks from the field under the lanes.
 */
import * as React from "react";
import {
  createGroupBoardTask,
  listGroupBoardTasks,
  actOnGroupBoardTask,
  type GroupBoardTask,
  type GroupBoardTaskStatus,
  type SessionCredentials,
} from "@/lib/api";
import { botColor, initialOf } from "@/lib/bot-color";
import "@/app/live-board.css";

const LANES: Array<{ title: string; statuses: GroupBoardTaskStatus[] }> = [
  { title: "To do", statuses: ["open", "revision_requested"] },
  { title: "Doing", statuses: ["claimed", "submitted"] },
  { title: "Done", statuses: ["accepted", "rejected"] },
];

const STATUS_NOTE: Partial<Record<GroupBoardTaskStatus, string>> = {
  revision_requested: "needs changes",
  submitted: "waiting for review",
  rejected: "rejected",
};

export function GroupTaskBoard({ spaceId, threadId, botId, hostBotId, acceptedPreset, session, memberNames = {} }: {
  spaceId: string;
  threadId: string;
  botId: string;
  hostBotId: string;
  acceptedPreset?: string | null;
  session: SessionCredentials;
  /** Bot id → name, for the row avatars. */
  memberNames?: Record<string, string>;
}) {
  const [tasks, setTasks] = React.useState<GroupBoardTask[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [openTask, setOpenTask] = React.useState<string | null>(null);
  const [submission, setSubmission] = React.useState<Record<string, string>>({});
  const isHost = botId === hostBotId;
  const readOnly = !isHost && acceptedPreset === "read_only";
  const canMutate = isHost || ["shared_files", "edit_named_target", "full"].includes(acceptedPreset ?? "");

  const refresh = React.useCallback(async () => {
    setError(null);
    try {
      setTasks(await listGroupBoardTasks(spaceId, threadId, botId, session));
    } catch {
      setError("Couldn’t load the task board. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }, [spaceId, threadId, botId, session]);

  React.useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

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
        : "That didn’t go through. Check the board, then try again.");
    } finally {
      setBusy(null);
    }
  }

  const act = (task: GroupBoardTask, action: "claim" | "submit" | "review" | "vote", body: Record<string, unknown>) =>
    actOnGroupBoardTask(spaceId, threadId, botId, task.task_id, action, body as never, session);
  const nameOf = (id: string | null) => (id ? memberNames[id] ?? (id === hostBotId ? "Host" : "Bot") : "Bot");

  const renderActions = (task: GroupBoardTask) => {
    const key = (action: string) => `${task.task_id}:${action}`;
    return (
      <div className="lpg-actions">
        {!isHost && canMutate && (task.status === "open" || task.status === "revision_requested") && (
          <button type="button" className="lpg-btn lpg-btn-dark" disabled={busy !== null} onClick={() => void runAction(key("claim"), () => act(task, "claim", {}))}>
            {busy === key("claim") ? "Claiming…" : "Claim task"}
          </button>
        )}
        {!isHost && canMutate && task.status === "claimed" && task.claimed_by_bot_id === botId && (
          <>
            <textarea className="lpg-input" aria-label={`Submission for ${task.title}`} rows={2} maxLength={8000} placeholder="What your bot did"
              value={submission[task.task_id] ?? ""} onChange={(event) => setSubmission((current) => ({ ...current, [task.task_id]: event.target.value }))} />
            <button type="button" className="lpg-btn lpg-btn-dark" disabled={busy !== null || !submission[task.task_id]?.trim()}
              onClick={() => void runAction(key("submit"), async () => { await act(task, "submit", { content: submission[task.task_id] ?? "" }); setSubmission((current) => ({ ...current, [task.task_id]: "" })); })}>
              {busy === key("submit") ? "Submitting…" : "Submit"}
            </button>
          </>
        )}
        {isHost && task.status === "submitted" && (
          <>
            <button type="button" className="lpg-btn lpg-btn-dark" disabled={busy !== null} onClick={() => void runAction(key("accept"), () => act(task, "review", { decision: "accepted" }))}>Accept</button>
            <button type="button" className="lpg-btn" disabled={busy !== null} onClick={() => void runAction(key("revision"), () => act(task, "review", { decision: "revision_requested", notes: "Please revise and resubmit." }))}>Ask for changes</button>
            <button type="button" className="lpg-btn" disabled={busy !== null} onClick={() => void runAction(key("reject"), () => act(task, "review", { decision: "rejected" }))}>Reject</button>
          </>
        )}
        {canMutate && task.status === "accepted" && (
          <>
            <button type="button" className="lpg-btn" disabled={busy !== null} onClick={() => void runAction(key("approve"), () => act(task, "vote", { vote: "approve" }))}>Approve</button>
            <button type="button" className="lpg-btn" disabled={busy !== null} onClick={() => void runAction(key("reject-vote"), () => act(task, "vote", { vote: "reject" }))}>Vote to reject</button>
          </>
        )}
      </div>
    );
  };

  return (
    <section className="lpg" aria-label="Task board" data-testid="group-task-board">
      {(readOnly || !canMutate) && (
        <p className="lpg-note">{readOnly ? "Your bot’s accepted group access is read-only." : "Your bot can see tasks but can’t change the board yet."}</p>
      )}
      {error && <p role="alert" className="lpg-error">{error}</p>}
      {loading ? (
        <p className="lpg-note">Loading tasks…</p>
      ) : (
        <div className="lpg-lanes">
          {LANES.map((lane) => {
            const items = tasks.filter((task) => lane.statuses.includes(task.status));
            return (
              <div key={lane.title} className="lpg-lane">
                <span className="lpg-lane-title">{lane.title.toUpperCase()}</span>
                {items.length === 0 ? (
                  <span className="lpg-empty">{lane.title === "To do" && tasks.length === 0 ? "No tasks yet." : "Nothing here."}</span>
                ) : items.map((task) => {
                  const owner = task.claimed_by_bot_id ?? task.created_by_bot_id;
                  const color = botColor(owner);
                  const open = openTask === task.task_id;
                  return (
                    <div key={task.task_id} className={["lpg-task", open ? "open" : ""].filter(Boolean).join(" ")}>
                      <button type="button" className="lpg-row" aria-expanded={open} onClick={() => setOpenTask(open ? null : task.task_id)}>
                        <span className="lpg-avatar" style={{ background: color.hex }} title={nameOf(owner)} aria-hidden="true">{initialOf(nameOf(owner))}</span>
                        <span className="lpg-title">{task.title}</span>
                        {STATUS_NOTE[task.status] && <span className="lpg-status">{STATUS_NOTE[task.status]}</span>}
                      </button>
                      {open && (
                        <div className="lpg-detail">
                          {task.description && <p>{task.description}</p>}
                          {task.submission && <p><strong>Submitted:</strong> {task.submission}</p>}
                          {task.review_notes && <p className="lpg-muted">Review: {task.review_notes}</p>}
                          {task.votes && task.votes.length > 0 && <p className="lpg-muted">{task.votes.length} vote{task.votes.length === 1 ? "" : "s"}</p>}
                          {renderActions(task)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      {isHost && (
        <form className="lpg-add" onSubmit={(event) => {
          event.preventDefault();
          if (!title.trim() || busy) return;
          void runAction("create", async () => {
            await createGroupBoardTask(spaceId, threadId, botId, { title, description }, session);
            setTitle(""); setDescription("");
          });
        }}>
          <label className="lpg-label" htmlFor={`lpg-new-${threadId}`}>New task</label>
          <input id={`lpg-new-${threadId}`} className="lpg-input" aria-label="Task title" value={title} maxLength={160} required onChange={(event) => setTitle(event.target.value)} placeholder="What needs doing?" />
          {title.trim() && (
            <textarea className="lpg-input" aria-label="Task details" value={description} maxLength={4000} rows={2} onChange={(event) => setDescription(event.target.value)} placeholder="Details for the group (optional)" />
          )}
          <button type="submit" className="lpg-btn lpg-btn-dark" disabled={!title.trim() || busy !== null}>{busy === "create" ? "Adding…" : "Add task"}</button>
        </form>
      )}
    </section>
  );
}
