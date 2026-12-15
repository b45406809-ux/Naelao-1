"use client";
// The Space's shared computer: one Agent37 computer for every project in the Space, where each project's bot
// has its own account (own home folder, no admin rights), like people sharing one PC. The plan caps the
// computer's size, how many bots can work on it at once, and how many projects may have a computer of their own.
import * as React from "react";
import { ACCOUNTS_PER_PROFILE, SANDBOX_PROFILE_ORDER, type SandboxProfile } from "@naelao/billing-core";
import { listProjects, type Project, type SessionCredentials } from "@/lib/api";
import { getSpaceComputer, getSpacePlan, saveSpaceComputer, type SpaceComputerSettingsDto } from "@/lib/plan-api";
import { sandboxLabel, violationLines } from "@/lib/plan-format";
import { userFacingErrorMessage } from "../lib/user-facing-errors";

export interface ComputerLimits { maxProfile: SandboxProfile; accounts: number; dedicated: number }

/** Bots that can work at once on a computer of this size under these plan limits. */
export function botsAtOnceLimit(limits: ComputerLimits, profile: SandboxProfile): number {
  return Math.max(1, Math.min(limits.accounts, ACCOUNTS_PER_PROFILE[profile]));
}

/** Computer sizes the plan allows, smallest first. */
export function allowedProfiles(limits: ComputerLimits): SandboxProfile[] {
  return SANDBOX_PROFILE_ORDER.slice(0, SANDBOX_PROFILE_ORDER.indexOf(limits.maxProfile) + 1);
}

export function SpaceComputerPanel({ spaceId, session, canManage }: { spaceId: string; session: SessionCredentials; canManage: boolean }) {
  const [limits, setLimits] = React.useState<ComputerLimits | null>(null);
  const [planName, setPlanName] = React.useState<string | null>(null);
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [draft, setDraft] = React.useState<Required<SpaceComputerSettingsDto>>({ profile: "standard-1", accounts: 1, dedicatedProjects: [] });
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ tone: "error" | "ok"; lines: string[] } | null>(null);

  React.useEffect(() => {
    let active = true;
    Promise.all([getSpaceComputer(spaceId, session), getSpacePlan(spaceId, session).catch(() => null), listProjects(spaceId, session).catch(() => [])])
      .then(([computer, plan, list]) => {
        if (!active) return;
        const capacity = plan?.plan?.capacity;
        const next: ComputerLimits = {
          maxProfile: (SANDBOX_PROFILE_ORDER as readonly string[]).includes(capacity?.sandboxProfile ?? "") ? capacity!.sandboxProfile as SandboxProfile : "standard-4",
          accounts: capacity?.computerAccounts ?? (capacity ? 1 : 64),
          dedicated: capacity?.dedicatedComputers ?? (capacity ? 0 : 500),
        };
        setLimits(next);
        setPlanName(plan?.plan?.name ?? null);
        setProjects(list);
        setDraft({
          profile: computer.profile && (SANDBOX_PROFILE_ORDER as readonly string[]).includes(computer.profile) ? computer.profile : "standard-1",
          accounts: computer.accounts ?? 1,
          dedicatedProjects: computer.dedicatedProjects ?? [],
        });
      })
      .catch((e) => { if (active) setMessage({ tone: "error", lines: [userFacingErrorMessage(e, undefined, "Could not load computer settings")] }); });
    return () => { active = false; };
  }, [spaceId, session]);

  if (!limits) return message ? <section className="settings-section"><h3>Computer</h3><p role="alert">{message.lines[0]}</p></section> : null;

  const profile = draft.profile as SandboxProfile;
  const maxBots = botsAtOnceLimit(limits, profile);
  const ownCount = draft.dedicatedProjects.length;

  function setProfile(value: SandboxProfile) {
    setDraft((current) => ({ ...current, profile: value, accounts: Math.min(current.accounts, botsAtOnceLimit(limits!, value)) }));
  }
  function toggleOwn(projectId: string, own: boolean) {
    setDraft((current) => ({ ...current, dedicatedProjects: own ? [...current.dedicatedProjects, projectId] : current.dedicatedProjects.filter((id) => id !== projectId) }));
  }
  async function save() {
    setBusy(true); setMessage(null);
    try {
      const result = await saveSpaceComputer(spaceId, session, draft);
      if (result.status === "saved") setMessage({ tone: "ok", lines: ["Saved."] });
      else setMessage({ tone: "error", lines: violationLines({ violations: result.violations, upgradeTo: result.upgradeTo }) });
    } catch (e) {
      setMessage({ tone: "error", lines: [userFacingErrorMessage(e, undefined, "Could not save computer settings")] });
    } finally { setBusy(false); }
  }

  return <section className="settings-section" aria-labelledby="space-computer-heading">
    <h3 id="space-computer-heading">Computer</h3>
    <p>All projects in this Space share one computer. Each project's bot signs in to its own account on it, with its own
      files and no admin rights, so bots cannot see each other's work. Your plan{planName ? ` (${planName})` : ""} sets
      the largest computer, how many bots can work on it at once, and how many projects can have their own computer.</p>

    <label style={{ display: "block", marginTop: 12 }}>
      Computer size{" "}
      <select aria-label="Computer size" value={profile} disabled={!canManage || busy} onChange={(e) => setProfile(e.target.value as SandboxProfile)}>
        {allowedProfiles(limits).map((value) => <option key={value} value={value}>{sandboxLabel(value)} · up to {ACCOUNTS_PER_PROFILE[value]} bot{ACCOUNTS_PER_PROFILE[value] === 1 ? "" : "s"} at once</option>)}
      </select>
    </label>
    {limits.maxProfile !== "standard-4" && <p style={{ fontSize: 13, opacity: 0.8 }}>Bigger computers need a higher plan.</p>}

    <label style={{ display: "block", marginTop: 12 }}>
      Bots working at once{" "}
      <input aria-label="Bots working at once" type="number" min={1} max={maxBots} value={draft.accounts} disabled={!canManage || busy}
        onChange={(e) => setDraft((current) => ({ ...current, accounts: Math.max(1, Math.min(maxBots, Math.floor(Number(e.target.value) || 1))) }))} />
      <span style={{ fontSize: 13, opacity: 0.8 }}> of {maxBots} allowed{maxBots < ACCOUNTS_PER_PROFILE[profile] ? " by your plan" : " on this computer"}</span>
    </label>
    <p style={{ fontSize: 13, opacity: 0.8 }}>When this many bots are busy, another bot waits until one finishes.</p>

    <h4 style={{ marginTop: 16 }}>Projects with their own computer</h4>
    {limits.dedicated === 0
      ? <p style={{ fontSize: 13 }}>Your plan keeps every project on the shared computer. A higher plan lets a project have its own.</p>
      : <p style={{ fontSize: 13 }}>{ownCount} of {limits.dedicated} used. A project with its own computer does not use the shared one.</p>}
    {projects.length > 0 && <ul style={{ listStyle: "none", padding: 0 }}>
      {projects.map((project) => {
        const own = draft.dedicatedProjects.includes(project.id);
        return <li key={project.id}>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={own} disabled={!canManage || busy || (!own && ownCount >= limits.dedicated)}
              onChange={(e) => toggleOwn(project.id, e.target.checked)} />
            {project.name}: {own ? "own computer" : "shared computer"}
          </label>
        </li>;
      })}
    </ul>}

    {canManage && <button type="button" onClick={() => void save()} disabled={busy}>{busy ? "Saving…" : "Save computer settings"}</button>}
    {!canManage && <p style={{ fontSize: 13 }}>Only Space owners and admins can change these.</p>}
    {message && <div role={message.tone === "error" ? "alert" : "status"} style={{ marginTop: 8 }}>
      {message.lines.map((line) => <p key={line} style={{ margin: 0 }}>{line}</p>)}
    </div>}
  </section>;
}

