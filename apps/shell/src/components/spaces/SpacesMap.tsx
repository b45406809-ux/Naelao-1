"use client";

// Live plan UI — Spaces (V1Spaces board): the current Space and its subspaces as a map, the
// Spaces you belong to, and a starting point for a new Space. Everything shown comes from the
// Space, sub-space, membership, project and marketplace APIs; nothing is sample data.
// Creating from a template hands off to Discover's Space templates list, which owns the
// activation review; a blank Space is created here directly.

import * as React from "react";
import Link from "next/link";
import "@/app/live-spaces.css";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import {
  ApiError,
  createDepartment,
  createSpace,
  listDepartmentProjects,
  listDepartments,
  listMySpaces,
  listProjects,
  listSpaceMembers,
  listSpaceTemplates,
  setDepartmentLead,
  type DepartmentOption,
  type Project,
  type SpaceMember,
  type SpaceSummary,
  type SpaceTemplateListing,
} from "@/lib/api";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { useIsMobile } from "@/components/live/MobileChrome";

interface SubspaceNode {
  department: DepartmentOption;
  projects: Project[] | null;
  nested: number;
}

const ROLE_LABEL: Record<SpaceSummary["role"], string> = { owner: "Owner", admin: "Admin", member: "Member" };

function priceLabel(template: SpaceTemplateListing): string {
  if (template.price_cents === 0) return "Free";
  const amount = `$${(template.price_cents / 100).toFixed(2)}`;
  return template.pricing_model && template.pricing_model !== "one_time" ? `${amount} · ${template.pricing_model.replace(/_/g, " ")}` : amount;
}

export function SpacesMap() {
  const product = useProduct();
  const { session } = useProductAuth();
  const { activeSpaceId, activeSpaceName } = useActiveSpace();
  const isPhone = useIsMobile();
  const creds = React.useMemo(
    () => (session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null),
    [session],
  );

  const [spaces, setSpaces] = React.useState<SpaceSummary[] | null>(null);
  const [spacesError, setSpacesError] = React.useState(false);
  const [nodes, setNodes] = React.useState<SubspaceNode[] | null>(null);
  const [mapError, setMapError] = React.useState(false);
  const [memberCount, setMemberCount] = React.useState<number | null>(null);
  const [members, setMembers] = React.useState<SpaceMember[]>([]);
  const [leadBusy, setLeadBusy] = React.useState<string | null>(null);
  const [leadError, setLeadError] = React.useState<{ departmentId: string; message: string } | null>(null);
  const [projectCount, setProjectCount] = React.useState<number | null>(null);
  const [templates, setTemplates] = React.useState<SpaceTemplateListing[] | null>(null);

  const [addingSubspace, setAddingSubspace] = React.useState(false);
  const [subspaceName, setSubspaceName] = React.useState("");
  const [subspaceBusy, setSubspaceBusy] = React.useState(false);
  const [subspaceError, setSubspaceError] = React.useState<string | null>(null);

  const [choice, setChoice] = React.useState<string>("blank");
  const [blankName, setBlankName] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [createNotice, setCreateNotice] = React.useState<string | null>(null);

  const loadSpaces = React.useCallback(() => {
    if (!creds) return;
    setSpacesError(false);
    listMySpaces(product.space_id, creds).then(setSpaces).catch(() => { setSpaces([]); setSpacesError(true); });
  }, [creds, product.space_id]);

  const loadMap = React.useCallback(() => {
    if (!creds || !activeSpaceId) return;
    setMapError(false);
    listDepartments(activeSpaceId, creds)
      .then(async (departments) => {
        const live = departments.filter((item) => item.status !== "archived" && item.status !== "deleted");
        const top = live.filter((item) => !item.parent_id);
        const withProjects = await Promise.all(top.map(async (department) => ({
          department,
          projects: await listDepartmentProjects(activeSpaceId, department.id, creds).catch(() => null),
          nested: live.filter((item) => item.parent_id === department.id).length,
        })));
        setNodes(withProjects);
      })
      .catch(() => { setNodes([]); setMapError(true); });
    listSpaceMembers(activeSpaceId, creds)
      .then((members) => {
        setMembers(members);
        setMemberCount(members.filter((member) => member.status === "active").length || members.length);
      })
      .catch(() => { setMembers([]); setMemberCount(null); });
    listProjects(activeSpaceId, creds)
      .then((projects) => setProjectCount(projects.filter((project) => project.status === "active").length))
      .catch(() => setProjectCount(null));
  }, [creds, activeSpaceId]);

  React.useEffect(() => { loadSpaces(); }, [loadSpaces]);
  React.useEffect(() => { loadMap(); }, [loadMap]);
  React.useEffect(() => {
    if (!creds) return;
    listSpaceTemplates(creds).then(setTemplates).catch(() => setTemplates([]));
  }, [creds]);

  const current = spaces?.find((space) => space.id === activeSpaceId) ?? null;
  const spaceName = current?.name ?? activeSpaceName ?? "This Space";
  const canManage = current ? current.role === "owner" || current.role === "admin" : false;
  const visibleSpaces = (spaces ?? []).filter((space) => space.membership_status !== "removed");
  const shownTemplates = (templates ?? []).slice(0, 3);

  async function addSubspace() {
    if (!creds || !activeSpaceId || !subspaceName.trim()) return;
    setSubspaceBusy(true);
    setSubspaceError(null);
    try {
      await createDepartment(activeSpaceId, subspaceName.trim(), creds);
      setSubspaceName("");
      setAddingSubspace(false);
      loadMap();
    } catch (error) {
      setSubspaceError(error instanceof Error ? error.message : "Could not add the subspace.");
    } finally {
      setSubspaceBusy(false);
    }
  }

  function memberName(endUserId: string | null | undefined): string | null {
    if (!endUserId) return null;
    const member = members.find((item) => item.end_user_id === endUserId);
    return member ? member.display_name?.trim() || member.email?.trim() || null : null;
  }

  async function changeLead(departmentId: string, leadEndUserId: string | null) {
    if (!creds || !activeSpaceId) return;
    const previous = nodes?.find((node) => node.department.id === departmentId)?.department.lead_end_user_id ?? null;
    const apply = (lead: string | null) => setNodes((current) => current?.map((node) => node.department.id === departmentId
      ? { ...node, department: { ...node.department, lead_end_user_id: lead } } : node) ?? current);
    apply(leadEndUserId);
    setLeadBusy(departmentId);
    setLeadError(null);
    try {
      await setDepartmentLead(activeSpaceId, departmentId, leadEndUserId, creds);
    } catch (error) {
      apply(previous);
      const code = error instanceof ApiError ? error.errorCode : undefined;
      setLeadError({ departmentId, message: code === "lead_must_be_member" ? "The lead must be a member of this Space."
        : code === "forbidden" ? "Only owners and admins can set a lead." : "Couldn’t set the lead. Try again." });
    } finally {
      setLeadBusy(null);
    }
  }

  async function createBlank() {
    if (!creds) return;
    if (choice !== "blank") {
      // Templates go through Discover's Space templates list, which reviews and activates them.
      window.location.assign(`/p/${product.slug}/discover?tab=space-templates&template=${encodeURIComponent(choice)}`);
      return;
    }
    if (!blankName.trim()) { setCreateError("Name the new Space first."); return; }
    setCreating(true);
    setCreateError(null);
    setCreateNotice(null);
    try {
      const created = await createSpace(product.space_id, creds, { name: blankName.trim() });
      if (created.status === "active") {
        window.location.assign(`/p/${product.slug}/spaces/${created.id}`);
        return;
      }
      setBlankName("");
      setCreateNotice(`${created.name} is being set up. It appears in Your Spaces when it is ready.`);
      loadSpaces();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Could not create the Space.");
    } finally {
      setCreating(false);
    }
  }

  const count = nodes?.length ?? 0;
  return (
    <div className="lsp-page">
      <div className="lsp-inner">
        <header className="lsp-head">
          <div>
            <div className="lsp-eyebrow">Spaces and subspaces</div>
            {!isPhone && <h1>Spaces</h1>}
          </div>
          <Link className="lsp-btn" href={`/p/${product.slug}/settings`}>Space settings</Link>
        </header>

        <div className="lsp-grid">
          <section className="lsp-card lsp-map-card" aria-label={`${spaceName} map`}>
            <div className="lsp-card-head">
              <h2>{spaceName} · map</h2>
              {canManage && (
                <button type="button" className="lsp-btn lsp-btn-sm" onClick={() => { setAddingSubspace((open) => !open); setSubspaceError(null); }}>
                  <LiveIcon name="plus" size={14} /> Add subspace
                </button>
              )}
            </div>
            {addingSubspace && (
              <form className="lsp-inline-form" onSubmit={(event) => { event.preventDefault(); void addSubspace(); }}>
                <input aria-label="Subspace name" placeholder="Front office, Back office…" value={subspaceName} onChange={(event) => setSubspaceName(event.target.value)} />
                <button type="submit" className="lsp-btn lsp-btn-dark lsp-btn-sm" disabled={subspaceBusy || !subspaceName.trim()}>{subspaceBusy ? "Adding…" : "Add"}</button>
                {subspaceError && <p role="alert" className="lsp-error">{subspaceError}</p>}
              </form>
            )}
            <div className="lsp-canvas">
              <div className="lsp-tree">
                <div className="lsp-node lsp-node-root">
                  <span className="lsp-tile">{(spaceName.trim()[0] ?? "S").toUpperCase()}</span>
                  <span className="lsp-node-text">
                    <strong>{spaceName}</strong>
                    <span>
                      Space
                      {memberCount != null ? ` · ${memberCount} member${memberCount === 1 ? "" : "s"}` : ""}
                      {projectCount != null ? ` · ${projectCount} project${projectCount === 1 ? "" : "s"}` : ""}
                    </span>
                  </span>
                </div>
                {nodes === null ? (
                  <p className="lsp-muted lsp-center" role="status">Loading subspaces…</p>
                ) : mapError ? (
                  <p className="lsp-muted lsp-center" role="alert">Couldn’t load subspaces. <button type="button" className="lsp-link" onClick={loadMap}>Retry</button></p>
                ) : count === 0 ? (
                  <p className="lsp-muted lsp-center">No subspaces yet.{canManage ? " Add one to split work between teams, like a front office and a back office." : ""}</p>
                ) : (
                  <>
                    <svg className="lsp-links" viewBox={`0 0 ${count * 100} 60`} preserveAspectRatio="none" aria-hidden="true">
                      {nodes.map((_, index) => {
                        const x = index * 100 + 50;
                        const mid = count * 50;
                        return <path key={index} d={`M ${mid} 0 C ${mid} 30, ${x} 30, ${x} 60`} />;
                      })}
                    </svg>
                    <div className="lsp-children" style={{ gridTemplateColumns: `repeat(${count}, minmax(180px, 1fr))` }}>
                      {nodes.map(({ department, projects, nested }) => {
                        const bots = (projects ?? []).filter((project) => project.status === "active");
                        const leadName = memberName(department.lead_end_user_id);
                        const activeMembers = members.filter((member) => !member.status || member.status === "active");
                        return (
                          <div key={department.id} className="lsp-node lsp-node-sub">
                          <Link href={`/p/${product.slug}/spaces/${activeSpaceId}/departments/${encodeURIComponent(department.id)}`} className="lsp-node-link">
                            <strong>{department.name}</strong>
                            <span className="lsp-node-meta">Subspace{nested ? ` · ${nested} inside` : ""}</span>
                            {bots.length > 0 && (
                              <span className="lsp-avatars" aria-label={`${bots.length} bots`}>
                                {bots.slice(0, 4).map((project) => <LiveBotAvatar key={project.id} id={project.id} name={project.name} size={22} />)}
                              </span>
                            )}
                            <span className="lsp-node-foot">
                              {projects === null ? "Projects unavailable" : `${bots.length} project${bots.length === 1 ? "" : "s"}`}
                            </span>
                          </Link>
                          {leadName && <span className="lsp-node-lead">{leadName} leads</span>}
                          {canManage && activeMembers.length > 0 && (
                            <select
                              className="lsp-lead-select"
                              aria-label={`Lead for ${department.name}`}
                              value={department.lead_end_user_id && leadName ? department.lead_end_user_id : ""}
                              disabled={leadBusy === department.id}
                              onChange={(event) => void changeLead(department.id, event.target.value || null)}
                            >
                              <option value="">No lead</option>
                              {activeMembers.map((member) => (
                                <option key={member.end_user_id} value={member.end_user_id}>{member.display_name?.trim() || member.email?.trim() || "Member"}</option>
                              ))}
                            </select>
                          )}
                          {leadError?.departmentId === department.id && <span role="alert" className="lsp-error">{leadError.message}</span>}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>

          <div className="lsp-side">
            <section className="lsp-card" aria-labelledby="lsp-yours">
              <h2 id="lsp-yours">Your Spaces</h2>
              {spaces === null ? (
                <p className="lsp-muted" role="status">Loading…</p>
              ) : spacesError ? (
                <p className="lsp-muted" role="alert">Couldn’t load your Spaces. <button type="button" className="lsp-link" onClick={loadSpaces}>Retry</button></p>
              ) : visibleSpaces.length === 0 ? (
                <p className="lsp-muted">You aren’t in any Space yet.</p>
              ) : (
                <div className="lsp-rows">
                  {visibleSpaces.map((space) => (
                    <Link key={space.id} href={`/p/${product.slug}/spaces/${space.id}`} className="lsp-row">
                      <span className="lsp-tile">{(space.name.trim()[0] ?? "S").toUpperCase()}</span>
                      <span className="lsp-row-text">
                        <strong>{space.name}</strong>
                        <span>
                          {space.id === activeSpaceId ? "Current · " : ""}
                          {ROLE_LABEL[space.role]}
                          {space.space_status !== "active" ? ` · ${space.space_status}` : ""}
                        </span>
                      </span>
                      <LiveIcon name="chevronRight" size={14} />
                    </Link>
                  ))}
                </div>
              )}
            </section>

            <section className="lsp-card" aria-labelledby="lsp-new">
              <h2 id="lsp-new">Start a new Space</h2>
              <p className="lsp-sub">Pick a starting point. A template sets up its bots, projects and areas; you review it before it is applied.</p>
              <div className="lsp-options" role="radiogroup" aria-label="Starting point">
                {shownTemplates.map((template) => (
                  <button key={template.id} type="button" role="radio" aria-checked={choice === template.id} className="lsp-option" onClick={() => setChoice(template.id)}>
                    <strong>{template.name}</strong>
                    {template.description && <span>{template.description}</span>}
                    <em>{priceLabel(template)}{template.author_name ? ` · by ${template.author_name}` : ""}</em>
                  </button>
                ))}
                <button type="button" role="radio" aria-checked={choice === "blank"} className="lsp-option" onClick={() => setChoice("blank")}>
                  <strong>Blank Space</strong>
                  <span>Start with the assistant only</span>
                </button>
              </div>
              {templates !== null && templates.length > 3 && (
                <Link className="lsp-link" href={`/p/${product.slug}/discover?tab=space-templates`}>All {templates.length} templates →</Link>
              )}
              {choice === "blank" && (
                <input className="lsp-input" aria-label="New Space name" placeholder="Name the new Space" value={blankName} onChange={(event) => setBlankName(event.target.value)} />
              )}
              {createError && <p role="alert" className="lsp-error">{createError}</p>}
              {createNotice && <p role="status" className="lsp-muted">{createNotice}</p>}
              <button type="button" className="lsp-btn lsp-btn-dark lsp-btn-wide" disabled={creating || !creds} onClick={() => void createBlank()}>
                <LiveIcon name="plus" size={15} /> {creating ? "Creating…" : choice === "blank" ? "Create a Space" : "Review and create"}
              </button>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
