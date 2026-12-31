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
import { t } from "@/lib/i18n/screens/panels-a";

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
  if (status === "provisioning") return <div style={{ marginBottom: 14 }}><Note role="status">{tries < 30 ? t("panelsA.dash.settingUp") : t("panelsA.dash.stillSettingUp")}</Note></div>;
  if (status !== "error") return null;
  return (
    <div style={{ marginBottom: 14 }}><Note tone="bad"><span className="n-line"><span style={{ flex: "1 1 200px" }}>{error || t("panelsA.dash.setupFailed")}</span>
      {roleAtLeast(space?.role, "admin") ? <Button size="small" tone="line" busy={busy} onClick={async () => {
        setBusy(true); setError("");
        try { await retrySpaceProvisioning(spaceId, session); setTries(0); reloadSpaces(); } catch (cause) { setError(cause instanceof ApiError && cause.errorCode === "provisioning_intent_unavailable" ? t("panelsA.dash.cannotRetry") : plainError(cause)); } finally { setBusy(false); }
      }}>{t("panelsA.dash.tryAgain")}</Button> : t("panelsA.dash.askAdmin")}</span></Note></div>);
}

const PERIODS = [{ value: "7d", days: 7, label: "panelsA.dash.week", title: "panelsA.analytics.thisWeek" }, { value: "30d", days: 30, label: "panelsA.days", title: "panelsA.dash.last30" }, { value: "90d", days: 90, label: "panelsA.days", title: "panelsA.dash.last90" }] as const;

export default function Dashboard({ spaceId, session, small }: PanelProps) {
  const setup = useSetup();
  const [period, setPeriod] = React.useState<Period>("7d");
  const fresh = setup !== null && !summarizeOnboarding(setup).complete;
  if (fresh) return <><SetupState spaceId={spaceId} session={session} /><Welcome steps={setup} small={small} /></>;
  if (small) return <><PanelHead title={t("panelsA.analytics.thisWeek")} /><WeekNumbers spaceId={spaceId} session={session} short /></>;
  return (
    <>
      <SetupState spaceId={spaceId} session={session} />
      <PanelHead title={t(PERIODS.find((item) => item.value === period)?.title ?? "panelsA.analytics.thisWeek")}><Segment<Period> label={t("panelsA.dash.period")} value={period} onChange={setPeriod} options={PERIODS.map((item) => ({ value: item.value, label: t(item.label, { count: item.days }) }))} /></PanelHead>
      <WeekNumbers spaceId={spaceId} session={session} period={period} />
      <Sub title={t("panelsA.crew.title")} />
      <div style={{ marginTop: 6, display: "flex", flexDirection: "column", flex: 1 }}><CrewTable limit={8} /></div>
    </>
  );
}
