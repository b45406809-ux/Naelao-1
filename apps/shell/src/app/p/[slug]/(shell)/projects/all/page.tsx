"use client";
import { resolveOrigamiDropKey } from "@naelao/types";

// Hire a bot creates one Bot/Project after its name, job, safe access defaults and review are set.

import * as React from "react";
import Link from "next/link";
import { Toast, useToast } from "@naelao/ui";
import { botColor } from "@/lib/bot-color";
import "@/app/live-pages.css";
import "@/app/live-bots.css";
import { LiveBotAvatar } from "@/components/live/LivePage";
import { LiveIcon } from "@/components/live/icons";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { botHref } from "@/lib/bot-routes";
import {
  createBotProject,
  type Project,
} from "@/lib/api";

const STEPS = ["Name & job", "Apps & limits", "Review"] as const;

export default function ProjectsAllPage() {
  const product = useProduct();
  const { activeSpaceId } = useActiveSpace();
  const { session } = useProductAuth();
  const { toast, show } = useToast();
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [step, setStep] = React.useState(0);
  const [creating, setCreating] = React.useState(false);
  const [hired, setHired] = React.useState<Project | null>(null);
  const nameRef = React.useRef<HTMLInputElement>(null);

  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  function startNew() {
    setHired(null);
    setName("");
    setDescription("");
    setStep(0);
    window.requestAnimationFrame(() => nameRef.current?.focus());
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!creds || !name.trim()) return;
    setCreating(true);
    try {
      const created = await createBotProject(activeSpaceId, creds, name.trim(), description.trim() || undefined);
      setHired(created);
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to create project");
    } finally {
      setCreating(false);
    }
  }

  const currentStep = hired ? STEPS.length : step;
  const previewName = (hired?.name ?? name.trim()) || "Your new bot";
  const previewId = hired?.id ?? (name.trim() || "new-bot");
  const previewColor = botColor(previewId);

  return (
    <div
      className="page-view lp-page lp-hire"
      style={{ ["--lp-bot" as string]: previewColor.hex, ["--lp-bot-rgb" as string]: previewColor.rgb }}
    >
      <div className="lp-hire-inner">
        <header className="lp-bx-head">
          <h1>Hire a bot</h1>
          <span className="lp-bx-tagline">{hired ? "Created" : `Step ${currentStep + 1} of ${STEPS.length}`}</span>
          <div className="lp-bx-actions">
            <Link className="lp-bx-btn" href={`/p/${product.slug}/bots`}>Cancel</Link>
          </div>
        </header>

        <div className="lp-hire-grid">
          <ol className="lp-hire-steps" aria-label="Hiring steps">
            {STEPS.map((label, index) => {
              const state = index < currentStep ? "done" : index === currentStep ? "current" : "todo";
              return (
                <li key={label} className={`lp-hire-step lp-hire-step-${state}`} aria-current={state === "current" ? "step" : undefined}>
                  <span className="lp-hire-step-dot" aria-hidden="true">{state === "done" ? "✓" : index + 1}</span>
                  {label}
                </li>
              );
            })}
          </ol>

          <section className="lp-bx-card lp-hire-main" aria-label={hired ? "Bot created" : STEPS[currentStep]}>
            <div className="lp-hire-who">
              <LiveBotAvatar id={previewId} name={previewName} avatarKey={resolveOrigamiDropKey(previewId, hired?.avatar_key)} size={44} />
              <span>
                <strong>{previewName}</strong>
                <span>{(hired?.description ?? description.trim()) ? `“${hired?.description ?? description.trim()}”` : "Describe the job and it will draft its own plan in its first chat."}</span>
              </span>
            </div>

            {hired ? (
              <>
                <p className="lp-hire-lead">{hired.name} is hired. Finish setting it up where each step happens.</p>
                <div className="lp-hire-plan">
                  <Link className="lp-hire-row" href={`/p/${product.slug}/connectors`}>
                    <span className="lp-hire-num">1</span>
                    <span className="lp-hire-row-text"><strong>Give it apps</strong><span>Apps start disconnected. Grant access only when you choose to connect one.</span></span>
                    <span aria-hidden="true">›</span>
                  </Link>
                  <Link className="lp-hire-row" href={botHref(product.slug, hired.id)}>
                    <span className="lp-hire-num">2</span>
                    <span className="lp-hire-row-text"><strong>Review its limits</strong><span>Server defaults apply; adjust the spend cap and execution limit in Bot settings.</span></span>
                    <span aria-hidden="true">›</span>
                  </Link>
                </div>
                <div className="lp-hire-actions">
                  <button type="button" className="lp-bx-btn" onClick={startNew}>Hire another</button>
                  <Link className="lp-bx-btn lp-bx-btn-dark" href={botHref(product.slug, hired.id)}>
                    <LiveIcon name="chat" size={16} />
                    Say hello to {hired.name}
                  </Link>
                </div>
              </>
            ) : (
              <form className="lp-hire-form" onSubmit={step === STEPS.length - 1 ? handleCreate : (event) => { event.preventDefault(); setStep((current) => Math.min(STEPS.length - 1, current + 1)); }}>
                {step === 0 ? <>
                  <label className="lp-bx-field">
                    Bot name
                    <input ref={nameRef} aria-label="Bot name" placeholder="Tess · Bookings" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} required />
                  </label>
                  <label className="lp-bx-field">
                    Job
                    <textarea aria-label="Job" rows={4} placeholder="Handle new booking requests and confirm them within the hour." value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
                  </label>
                </> : step === 1 ? <>
                  <h2>Apps & limits</h2>
                  <p className="lp-bx-muted">This Bot starts with no connected apps. You choose and authorize each app after creation.</p>
                  <p className="lp-bx-muted">The server’s current plan limits and default execution ceiling (Tier 5) apply. This screen does not estimate or override them; review the actual limits in Bot settings after creation.</p>
                </> : <>
                  <h2>Review before creating</h2>
                  <dl className="lp-hire-review">
                    <dt>Bot</dt><dd>{name.trim()}</dd>
                    <dt>Job</dt><dd>{description.trim() || "No job description"}</dd>
                    <dt>Apps</dt><dd>None connected; no app access granted</dd>
                    <dt>Limits</dt><dd>Current server plan limits and default execution ceiling (Tier 5)</dd>
                    <dt>Experience</dt><dd>Live Plan chat with canvas</dd>
                  </dl>
                </>}
                <div className="lp-hire-actions">
                  {step === 0 ? <Link className="lp-bx-btn" href={`/p/${product.slug}/bots`}>Cancel</Link> : <button type="button" className="lp-bx-btn" onClick={() => setStep((current) => Math.max(0, current - 1))}>Back</button>}
                  {step < STEPS.length - 1 ? <button type="submit" className="lp-bx-btn lp-bx-btn-dark" disabled={!name.trim()}>Continue</button> : <button type="submit" className="lp-bx-btn lp-bx-btn-dark" disabled={creating || !name.trim() || !creds}>{creating ? "Creating…" : "Create Bot"}</button>}
                </div>
              </form>
            )}
          </section>
        </div>
      </div>
      <Toast toast={toast} />
    </div>
  );
}
