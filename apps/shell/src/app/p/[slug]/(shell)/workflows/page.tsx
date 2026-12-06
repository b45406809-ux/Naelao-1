"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@naelao/ui";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listProjects, type Project } from "@/lib/api";
import { AssistantSidePanelBody } from "@/components/AssistantSidePanels";
import { WorkflowPlanComposer } from "@/components/WorkflowPlanComposer";
import { describeWorkflowError } from "@/lib/workflow-error-message";
import { LiveCard, LivePage, LivePageHeader } from "@/components/live/LivePage";
import "@/app/live-pages-ws-content.css";
import { useIsMobile } from "@/components/live/MobileChrome";

export default function WorkflowsPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const session = useSessionCredentials();
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [projectId, setProjectId] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [retry, setRetry] = React.useState(0);
  React.useEffect(() => {
    if (!session) return;
    let live = true;
    setLoading(true); setError(null); setProjects([]); setProjectId("");
    listProjects(activeSpaceId, session).then(items => {
      if (!live) return;
      const active = items.filter(p => p.status !== "archived");
      setProjects(active); setProjectId(active[0]?.id ?? "");
    }).catch(cause => { if (live) setError(describeWorkflowError(cause, "Couldn't load projects.")); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [activeSpaceId, session, retry]);
  const selected = projects.find(p => p.id === projectId);
  // Phone (MWorkflows): the list comes first and the step builder folds away until asked for.
  const isMobile = useIsMobile();
  const [builderOpen, setBuilderOpen] = React.useState(false);
  function describeWorkflow() {
    setBuilderOpen(true);
    requestAnimationFrame(() => {
      const input = document.getElementById("workflow-plan-name");
      input?.scrollIntoView({ behavior: "smooth", block: "center" });
      (input as HTMLInputElement | null)?.focus({ preventScroll: true });
    });
  }
  return <LivePage>
    <LivePageHeader
      title="Workflows"
      sub="Build workflows and schedule recurring work for each project’s internal planner. External channel conversations are handled by installed project extensions."
      actions={selected && session ? <button type="button" className="lp-btn lp-btn-primary" onClick={describeWorkflow}>Describe a workflow</button> : null}
    />
    {loading ? <p role="status" className="lp-empty">Loading projects…</p> : error ? <div role="alert" className="lp-alert"><p style={{ margin: 0 }}>{error}</p><Button onClick={() => setRetry(value => value + 1)}>Retry</Button></div> : !projects.length ? <LiveCard title="Create a project to automate your work"><p className="lp-note" style={{ marginBottom: 12 }}>Each workflow belongs to a project, with its own files and access permissions.</p><Link className="lp-btn lp-btn-primary" href={`/p/${product.slug}/projects/all`}>Choose a project template</Link></LiveCard> : <>
      <div className="lp-toolbar lp-wf-project">
        <label htmlFor="workflow-project" className="lp-label">Project</label>
        <select id="workflow-project" className="form-input" value={projectId} onChange={event => setProjectId(event.target.value)}>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </div>
      {selected && session && <div key={`${activeSpaceId}:${selected.id}`} className="lp-grid lp-wf-grid">
        {isMobile ? null : <LiveCard title="Build a workflow" sub={`Steps run in order inside ${selected.name}`}>
          <WorkflowPlanComposer spaceId={activeSpaceId} projectId={selected.id} session={session} />
        </LiveCard>}
        <LiveCard title="All workflows" sub="Scheduled and recurring work">
          <AssistantSidePanelBody tab="crons" spaceId={activeSpaceId} projectId={selected.id} session={session} isChildSpace={activeSpaceId !== product.space_id} />
        </LiveCard>
        {isMobile ? <details className="lp-card lp-wf-builder" open={builderOpen} onToggle={event => setBuilderOpen(event.currentTarget.open)}>
          <summary className="lp-card-title">Build a workflow step by step</summary>
          <WorkflowPlanComposer spaceId={activeSpaceId} projectId={selected.id} session={session} />
        </details> : null}
      </div>}
    </>}
  </LivePage>;
}
