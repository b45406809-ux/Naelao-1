"use client";

import { useCallback, useEffect, useState } from "react";
import { withErrorRef } from "@/lib/api";
import {
  isForbidden, isSwitchedOff, listPartners, listReleases, partnerActions, reviewPartner, reviewRelease,
  type Partner, type Release,
} from "@/lib/partners";

// Theme tokens, not Tailwind grays: this page is read on a phone in light or dark.
const card = "rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2";
const button = "btn min-h-11 justify-center";
const muted = "text-sm text-[var(--text2)]";

export default function PartnersPage() {
  const [partners, setPartners] = useState<Partner[]>([]);
  const [releases, setReleases] = useState<Release[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "forbidden" | "off">("loading");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [nextPartners, nextReleases] = await Promise.all([listPartners(), listReleases()]);
      setPartners(nextPartners);
      setReleases(nextReleases);
      setStatus("ready");
    } catch (err) {
      if (isForbidden(err)) setStatus("forbidden");
      else if (isSwitchedOff(err)) setStatus("off");
      else { setStatus("ready"); setError(withErrorRef(err, "Could not load partners")); }
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function send(question: string, write: () => Promise<void>) {
    if (busy || !window.confirm(question)) return;
    setBusy(true);
    setError(null);
    try { await write(); }
    catch (err) { setError(withErrorRef(err, "Could not save")); }
    await load();
    setBusy(false);
  }

  if (status === "forbidden") return <p role="alert" className="text-base text-[var(--text)]">Only the Naelao team can do this.</p>;
  if (status === "off") return <p className="text-base text-[var(--text)]">The partner program is switched off here.</p>;

  const nameOf = (spaceId: string) => partners.find((p) => p.space_id === spaceId)?.name ?? spaceId;

  return (
    <div className="mx-auto max-w-xl space-y-6 break-words text-[var(--text)]">
      <div>
        <h1 className="text-2xl font-bold">Partners</h1>
        <p className={muted}>An approved partner can link clients, see whether their scheduled work runs, set a monthly limit and offer releases.</p>
      </div>
      {error && <p role="alert" className="rounded-lg border border-red-500 px-3 py-2 text-sm">{error}</p>}
      {status === "loading" ? <p className={muted}>Loading…</p> : (
        <>
          <section aria-labelledby="apps-title" className="space-y-3">
            <h2 id="apps-title" className="text-lg font-semibold">Applications and partners</h2>
            {!partners.length ? <p className={muted}>None yet.</p> : partners.map((partner) => (
              <article key={partner.space_id} className={card}>
                <h3 className="font-semibold">{partner.name}</h3>
                <p className={muted}>{partner.country} · {partner.field} · {partner.status}</p>
                <p className="text-sm"><strong>Sells:</strong> {partner.offering}</p>
                <p className="text-sm"><strong>Experience:</strong> {partner.experience}</p>
                <div className="grid grid-cols-2 gap-2">
                  {partnerActions(partner).map((action) => (
                    <button key={action.status} type="button" disabled={busy} className={`${button} ${action.status === "approved" ? "btn-primary" : "btn-secondary"}`}
                      onClick={() => void send(`${action.label} ${partner.name}?`, () => reviewPartner(partner.space_id, action.status))}>{action.label}</button>
                  ))}
                </div>
              </article>
            ))}
          </section>
          <section aria-labelledby="releases-title" className="space-y-3">
            <h2 id="releases-title" className="text-lg font-semibold">Releases waiting</h2>
            {!releases.length ? <p className={muted}>None.</p> : releases.map((release) => (
              <article key={release.id} className={card}>
                <h3 className="font-semibold">{release.extension_id} {release.version}</h3>
                <p className={muted}>From {nameOf(release.publisher_space_id)}. It holds plain pages and data tables only.</p>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" disabled={busy} className={`${button} btn-primary`} onClick={() => void send(`Offer ${release.extension_id} to this partner's clients?`, () => reviewRelease(release.id, "listed"))}>Offer it</button>
                  <button type="button" disabled={busy} className={`${button} btn-secondary`} onClick={() => void send(`Reject ${release.extension_id}?`, () => reviewRelease(release.id, "rejected"))}>Reject</button>
                </div>
              </article>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
