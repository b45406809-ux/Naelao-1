"use client";

import * as React from "react";
import { retrySpaceProvisioning } from "@/lib/api";
import { summarizeOnboarding } from "@/lib/onboarding-checklist";
import { ApiError } from "@/lib/request";
import { roleAtLeast } from "@/lib/roles";
import { Button, Note, PanelHead, Segment, plainError } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { CrewTable, WeekNumbers, type Period } from "./work/board";
import { Sub } from "./work/parts";
import { Welcome, useSetup } from "./work/setup";

/** A new Space is set up in the background. Until then its settings are not there yet. */
function SetupState({ spaceId, session }: Pick<PanelProps, "spaceId" | "session">) {
  const { space, reloadSpaces } = useShell();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [tries, setTries] = React.useState(0);
  const status = space?.space_status;
  React.useEffect(() => {
    if (status !== "provisioning" || tries >= 30) return;
    const timer = window.setTimeout(() => { setTries((now) => now + 1); reloadSpaces(); }, 4000);
    return () => window.clearTimeout(timer);
  }, [status, tries, reloadSpaces]);
  if (status === "provisioning") return <div style={{ marginBottom: 14 }}><Note role="status">{tries < 30 ? "Your Space is being set up. This takes about a minute." : "Setup is still going on. Check again in a while."}</Note></div>;
  if (status !== "error") return null;
  return (
    <div style={{ marginBottom: 14 }}><Note tone="bad"><span className="n-line"><span style={{ flex: "1 1 200px" }}>{error || "Setting up this Space went wrong, so some of its settings are missing."}</span>
      {roleAtLeast(space?.role, "admin") ? <Button size="small" tone="line" busy={busy} onClick={async () => {
        setBusy(true); setError("");
        try { await retrySpaceProvisioning(spaceId, session); setTries(0); reloadSpaces(); } catch (cause) { setError(cause instanceof ApiError && cause.errorCode === "provisioning_intent_unavailable" ? "This Space can't be set up again from here. Ask support to restore it." : plainError(cause)); } finally { setBusy(false); }
      }}>Try again</Button> : "Ask an owner or admin to try again."}</span></Note></div>);
}

const PERIODS: ReadonlyArray<{ value: Period; label: string; title: string }> = [{ value: "7d", label: "Week", title: "This week" }, { value: "30d", label: "30 days", title: "Last 30 days" }, { value: "90d", label: "90 days", title: "Last 90 days" }];

export default function Dashboard({ spaceId, session, small }: PanelProps) {
  const setup = useSetup();
  const [period, setPeriod] = React.useState<Period>("7d");
  const fresh = setup !== null && !summarizeOnboarding(setup).complete;
  if (fresh) return <><SetupState spaceId={spaceId} session={session} /><Welcome steps={setup} small={small} /></>;
  if (small) return <><PanelHead title="This week" /><WeekNumbers spaceId={spaceId} session={session} short /></>;
  return (
    <>
      <SetupState spaceId={spaceId} session={session} />
      <PanelHead title={PERIODS.find((item) => item.value === period)?.title}><Segment label="Period" value={period} onChange={setPeriod} options={PERIODS} /></PanelHead>
      <WeekNumbers spaceId={spaceId} session={session} period={period} />
      <Sub title="Crew right now" />
      <div style={{ marginTop: 6, display: "flex", flexDirection: "column", flex: 1 }}><CrewTable limit={8} /></div>
    </>
  );
}
