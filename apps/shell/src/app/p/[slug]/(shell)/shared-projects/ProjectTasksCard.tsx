"use client";

import * as React from "react";
import type { SessionCredentials } from "@/lib/api";
import { addProjectTask, listProjectTasks, setProjectTaskDone, type ProjectTask } from "@/lib/api/shared-projects";

/** The Project's shared to-do list: anyone here adds a task and ticks it off. */
export function ProjectTasksCard({ spaceId, session, projectId }: { spaceId: string; session: SessionCredentials; projectId: string }) {
  const [tasks, setTasks] = React.useState<ProjectTask[] | null>(null);
  const [title, setTitle] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const load = React.useCallback(() => listProjectTasks(spaceId, session, projectId).then((listed) => setTasks(listed.data)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spaceId, projectId, session.sessionToken]);
  React.useEffect(() => { void load().catch(() => setError("Tasks could not be loaded.")); }, [load]);
  const run = async (change: () => Promise<unknown>, failed: string) => {
    setBusy(true);
    setError(null);
    try { await change(); await load(); } catch { setError(failed); } finally { setBusy(false); }
  };
  return (
    <div className="lp-cv-members">
      {tasks?.length === 0 && <p className="lp-cv-note">No tasks yet.</p>}
      {tasks?.map((task) => (
        <label key={task.task_id} className="lp-cv-note">
          <input type="checkbox" checked={task.status === "accepted"} disabled={busy}
            onChange={(event) => void run(() => setProjectTaskDone(spaceId, session, projectId, task.task_id, event.target.checked), "That could not be changed.")} />{" "}
          {task.status === "accepted" ? <s>{task.title}</s> : task.title}
        </label>
      ))}
      <form onSubmit={(event) => {
        event.preventDefault();
        if (title.trim()) void run(async () => { await addProjectTask(spaceId, session, projectId, title.trim()); setTitle(""); }, "The task could not be added.");
      }}>
        <input aria-label="New task" placeholder="Add a task" value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} />
        <button type="submit" disabled={busy || !title.trim()}>Add</button>
      </form>
      {error && <p className="lp-cv-note" role="alert">{error}</p>}
    </div>
  );
}
