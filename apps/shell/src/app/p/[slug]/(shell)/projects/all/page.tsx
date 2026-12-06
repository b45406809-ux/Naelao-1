"use client";

// Projects are generic workspaces. The four kernel kinds select interaction layout; installed
// Space Templates/extensions supply domain behavior and project-specific setup.

import * as React from "react";
import Link from "next/link";
import { Button, Modal, FormInput, FormTextarea, useToast, Toast } from "@naelao/ui";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages-core-lists.css";
import { LiveBotAvatar, LiveCard, LivePage, LivePageHeader, LivePill } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { PROJECT_KINDS, type ProjectKind } from "@naelao/agent-sdk";
import { botHref } from "@/lib/bot-routes";
import {
  listProjects,
  createProject,
  type Project,
} from "@/lib/api";

export default function ProjectsAllPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const { session } = useProductAuth();
  const { toast, show } = useToast();
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [modalOpen, setModalOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [projectKind, setProjectKind] = React.useState<ProjectKind>("DualPane");
  const [creating, setCreating] = React.useState(false);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  const refresh = React.useCallback(async () => {
    if (!creds) return;
    setLoading(true);
    setLoadError(null);
    try {
      setProjects(await listProjects(activeSpaceId, creds));

    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Couldn't load projects");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, session]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  function openModal() {
    setName("");
    setDescription("");
    setProjectKind("DualPane");
    setModalOpen(true);
  }

  async function handleCreateNamed(e: React.FormEvent) {
    e.preventDefault();
    if (!creds || !name.trim()) return;
    setCreating(true);
    try {
      await createProject(activeSpaceId, creds, name.trim(), description.trim() || undefined, projectKind);
      setModalOpen(false);
      await refresh();
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to create project");
    } finally {
      setCreating(false);
    }
  }

  return (
    <LivePage className="lp-projects">
      <LivePageHeader
        title="All Projects"
        sub="Workspaces your agents access through threads."
        actions={
          <button type="button" className="lp-btn lp-btn-primary" onClick={openModal} disabled={loading || !!loadError}>
            <LiveIcon name="plus" size={16} />
            New Project
          </button>
        }
      />

      {loading ? (
        <LiveCard><output className="lp-empty">Loading…</output></LiveCard>
      ) : loadError ? (
        <div className="lp-alert" role="alert"><span>{loadError}</span><button type="button" className="lp-btn lp-btn-sm" onClick={() => void refresh()}>Retry</button></div>
      ) : projects.length === 0 ? (
        <LiveCard><p className="lp-empty">No projects yet.</p></LiveCard>
      ) : (
        <div className="lp-grid lp-grid-3">
          {projects.map((p) => {
            const color = botColor(p.id);
            return (
              <Link key={p.id} href={botHref(product.slug, p.id)} className="lp-card lp-cl-bot-card lp-cl-link-card" style={{ ["--lp-bot" as string]: color.hex, ["--lp-bot-rgb" as string]: color.rgb }}>
                <div className="lp-cl-bot-head">
                  <LiveBotAvatar id={p.id} name={p.name} size={40} />
                  <div className="lp-row-text">
                    <strong>{p.name}</strong>
                    <span>{p.role === "space" ? "Space bot" : p.kind ?? "Project"}</span>
                  </div>
                  {p.bot_paused ? <LivePill tone="muted">Paused</LivePill> : null}
                </div>
                {p.description && <p className="lp-cl-bot-desc">{p.description}</p>}
                <div className="lp-cl-bot-meta">{p.max_threads > 0 ? `Up to ${p.max_threads} threads` : "Unlimited threads"}</div>
              </Link>
            );
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        width={760}
        title="New Project"
        footer={
          <>
            <Button variant="secondary" type="button" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button onClick={handleCreateNamed} disabled={creating || !name.trim()}>{creating ? "Creating…" : "Create"}</Button>
          </>
        }
      >
        <form onSubmit={handleCreateNamed} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <FormInput aria-label="Project name" placeholder="Project name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            <FormTextarea placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
            <label style={{ display: "grid", gap: 6, fontSize: 12, color: "var(--text2)" }}>
              Project layout
              <select aria-label="Project layout" value={projectKind} onChange={(e) => setProjectKind(e.target.value as ProjectKind)}>
                {PROJECT_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
              </select>
            </label>
        </form>
      </Modal>
      <Toast toast={toast} />
    </LivePage>
  );
}
