"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { addProjectTask, listProjectTasks, setProjectTaskDone, type ProjectTask } from "@/lib/api/shared-projects";
import { Button, Empty, Failed, Input, Loading, More, PanelHead, Ring, useFeedback, useLoad } from "../kit";
import { Problem, errorText, useAct } from "./people/parts";
import type { PanelProps } from "./registry";

const isDone = (task: ProjectTask) => task.status === "accepted";
/** Tasks from an older shared chat can be half-way; the rest are simply open. */
const HALFWAY: Record<string, string> = { claimed: "Being done", submitted: "Ready to check", revision_requested: "Needs changes", rejected: "Turned down" };

export default function ProjectBoard({ spaceId, session, project, small }: PanelProps) {
  const id = project?.id ?? "";
  const { data, error, reload, setData } = useLoad(async () => id ? (await listProjectTasks(spaceId, session, id)).data : [], [spaceId, id]);
  const { say } = useFeedback();
  const { busy, error: problem, act } = useAct();
  const [title, setTitle] = React.useState("");
  if (!project) return <Empty title="Open a project to see its tasks" />;

  const mark = async (task: ProjectTask, done: boolean) => {
    const show = (status: string) => setData((now) => now?.map((item) => item.task_id === task.task_id ? { ...item, status } : item) ?? null);
    show(done ? "accepted" : "open");
    try { await setProjectTaskDone(spaceId, session, id, task.task_id, done); if (done) say(t("t.done"), () => void mark(task, false)); } catch (cause) { show(task.status); say(errorText(cause)); }
  };
  const add = (event: React.FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (text) void act("add", async () => { await addProjectTask(spaceId, session, id, text); setTitle(""); await reload(); });
  };
  const row = (task: ProjectTask) => (
    <button key={task.task_id} type="button" role="checkbox" aria-checked={isDone(task)} className="n-soft" onClick={() => void mark(task, !isDone(task))} style={{ width: "100%", border: 0, textAlign: "start" }}>
      {isDone(task) ? <Ring state="done" size={18} /> : <span aria-hidden="true" style={{ flex: "none", width: 16, height: 16, margin: 1, borderRadius: "50%", border: "1.8px solid var(--ring)" }} />}
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", ...(isDone(task) ? { color: "var(--grey)", textDecoration: "line-through" } : {}) }}>{task.title}</span>
      {HALFWAY[task.status] ? <span className="n-small n-grey">{HALFWAY[task.status]}</span> : null}
    </button>
  );
  const open = data?.filter((task) => !isDone(task)) ?? [], done = data?.filter(isDone).reverse() ?? [];
  const list = { display: "grid", gap: 6 } as const;
  return (
    <>
      <PanelHead title="Tasks">{data?.length ? <span className="n-grey n-push">{done.length} of {data.length} done</span> : null}</PanelHead>
      <div className="n-stack" style={{ marginTop: 12 }}>
        {error ? <Failed onRetry={() => void reload()}>The tasks did not load.</Failed> : !data ? <Loading /> : <>
          {open.length ? <div style={list}>{(small ? open.slice(0, 5) : open).map(row)}{small && open.length > 5 ? <span className="n-small n-grey">{open.length - 5} more</span> : null}</div>
            : <Empty title={done.length ? "Everything is done" : "No tasks yet"}>{done.length ? null : <span>What you add here is seen by everyone in the project.</span>}</Empty>}
          <form onSubmit={add} style={{ display: "flex", gap: 8 }}>
            <Input aria-label="New task" placeholder="Add a task" maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} style={{ flex: 1, minWidth: 0 }} />
            <Button type="submit" size="big" tone={title.trim() ? "dark" : "soft"} busy={busy === "add"} disabled={!title.trim()}>Add</Button>
          </form>
          <Problem>{problem}</Problem>
          {done.length && !small ? <More title={`Done (${done.length})`}><div style={list}>{done.map(row)}</div></More> : null}
        </>}
      </div>
    </>
  );
}
