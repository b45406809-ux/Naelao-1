"use client";

import * as React from "react";
import { formFromLimits, limitsFromForm, type LimitsForm } from "@/lib/action-limits-form";
import { getActionLimits, saveActionLimits, type ActionLimits, type SessionCredentials } from "@/lib/api";

/** D14.M1.4: what this Space's bots may spend and send. Empty means no limit. */
export function ActionLimitsPanel({ spaceId, session, canManage }: { spaceId: string; session: SessionCredentials; canManage: boolean }) {
  const [form, setForm] = React.useState<LimitsForm | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState<ActionLimits | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    setForm(null);
    setConfirming(null);
    getActionLimits(spaceId, session)
      .then((limits) => { if (active) { setForm(formFromLimits(limits)); setMessage(null); } })
      .catch(() => { if (active) setMessage("Could not load the limits."); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the token identifies the viewer.
  }, [spaceId, session.sessionToken]);

  async function save(limits: ActionLimits, confirmed: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      setForm(formFromLimits(await saveActionLimits(spaceId, session, limits, confirmed)));
      setConfirming(null);
      setMessage("Saved.");
    } catch (error) {
      const code = (error as { errorCode?: string }).errorCode;
      if (code === "confirmation_required") setConfirming(limits);
      else setMessage(error instanceof Error ? error.message : "Could not save the limits.");
    } finally {
      setBusy(false);
    }
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    const limits = limitsFromForm(form, Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (typeof limits === "string") setMessage(limits);
    else void save(limits, false);
  }

  const field = (key: keyof LimitsForm, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="lpa-set-row">
      <span className="lpa-set-label">{label}</span>
      <input {...props} value={form![key]} disabled={!canManage || busy} onChange={(e) => { setForm({ ...form!, [key]: e.target.value }); setConfirming(null); }} />
    </label>
  );
  const area = (key: "recipients" | "domains", label: string, hint: string) => (
    <label className="lpa-set-row">
      <span><span className="lpa-set-label">{label}</span><span className="lpa-set-sub">{hint}</span></span>
      <textarea rows={3} value={form![key]} disabled={!canManage || busy} onChange={(e) => { setForm({ ...form!, [key]: e.target.value }); setConfirming(null); }} />
    </label>
  );

  return (
    <section aria-label="Spending and messaging limits">
      <h3 className="lpa-set-label">Spending and messaging limits</h3>
      <p className="lst-card-sub">Bots cannot go past these, even with your approval. Empty means no limit.</p>
      {!form ? <p role="status">{message ?? "Loading…"}</p> : (
        <form onSubmit={submit} className="lpa-set-group">
          {field("amount", "Largest single payment", { inputMode: "decimal", placeholder: "No limit" })}
          {field("currency", "Currency", { maxLength: 3 })}
          {field("perDay", "Messages per day", { inputMode: "numeric", placeholder: "No limit" })}
          {area("recipients", "Allowed recipients", "One address or number per line.")}
          {area("domains", "Allowed email domains", "Like example.com. Added to the recipients above.")}
          {field("quietStart", "Quiet hours from", { type: "time" })}
          {field("quietEnd", "Quiet hours until", { type: "time" })}
          {confirming && (
            <div role="alert">
              <p>This lets your bots do more than before.</p>
              <button type="button" className="lpa-btn lpa-btn-sm" disabled={busy} onClick={() => void save(confirming, true)}>Yes, relax the limits</button>
            </div>
          )}
          {canManage ? <button type="submit" className="lpa-btn lpa-btn-sm" disabled={busy}>Save limits</button> : <p className="lpa-set-sub">Only an owner or admin can change these.</p>}
          {message && <p role="status">{message}</p>}
        </form>
      )}
    </section>
  );
}
