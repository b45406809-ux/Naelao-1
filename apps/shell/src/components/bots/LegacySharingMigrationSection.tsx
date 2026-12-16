import * as React from "react";
import type { LegacyBotSharingPreview } from "@/lib/api";

// D03 bot page split: the Space-admin legacy sharing migration card. Actions and state stay with the page.
export function LegacySharingMigrationSection({ loadError, preview, busy, error, onAction }: {
  loadError: boolean;
  preview: LegacyBotSharingPreview | null;
  busy: boolean;
  error: string | null;
  onAction: (action: "convert" | "retire") => void;
}) {
  return (
    <section aria-label="Legacy bot sharing migration" className="lp-bx-sub">
      <h3>Legacy sharing migration</h3>
      {loadError ? <p role="alert" className="lp-bx-muted">Migration status is unavailable. Refresh the page and try again.</p>
        : !preview ? <output aria-live="polite" className="lp-bx-muted">Loading this Space’s migration status…</output>
          : preview.legacy_sharing_retired
            ? <output aria-live="polite" className="lp-bx-muted">Legacy sharing was retired for this Space. Owner chats stay private; {preview.open_quarantine_records} unresolved quarantine record{preview.open_quarantine_records === 1 ? "" : "s"} remain in private admin metadata.</output>
            : <>
              <p className="lp-bx-muted">
                {preview.candidate_projects} shared/public bot{preview.candidate_projects === 1 ? "" : "s"} and {preview.candidate_legacy_group_chats} legacy group chat{preview.candidate_legacy_group_chats === 1 ? "" : "s"} remain. Conversion creates owner-approved, read-only group invitations; ambiguous records are quarantined without exposing identities here.
              </p>
              <div className="lp-bx-row-actions">
                {(preview.candidate_projects > 0 || preview.candidate_legacy_group_chats > 0) && <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={busy} onClick={() => onAction("convert")}>
                  {busy ? "Working…" : "Convert up to 20 records"}
                </button>}
                {preview.candidate_projects === 0 && preview.candidate_legacy_group_chats === 0 && <button type="button" className="lp-bx-btn lp-bx-btn-sm" disabled={busy} onClick={() => onAction("retire")}>
                  {busy ? "Retiring…" : "Retire legacy sharing"}
                </button>}
              </div>
              <p className="lp-bx-muted">
                Ready: {preview.ready_projects} bots, {preview.ready_legacy_group_chats} groups · {preview.open_quarantine_records} unresolved private quarantine record{preview.open_quarantine_records === 1 ? "" : "s"}
              </p>
              {error && <p role="alert" className="lp-bx-error">{error}</p>}
            </>}
    </section>
  );
}
