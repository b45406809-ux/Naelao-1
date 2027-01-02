"use client";

import * as React from "react";
import { t } from "@/lib/i18n/screens/machines";
import type { SessionCredentials } from "@/lib/api";
import { cloudDesktop, type DesktopReply } from "@/lib/api/businesses";
import { Button, Note, Row, Rows } from "../../kit";
import { MachineScreen } from "./Screen";

const STATUS_MS = 5_000;

export function desktopProblem(error: string | undefined): string {
  if (error === "desktop_plan_required") return t("machines.deskPlan");
  if (error === "desktop_all_in_use") return t("machines.deskBusy");
  if (error === "desktop_no_credits") return t("machines.deskNoCredits");
  if (error === "desktop_network_off") return t("machines.deskNoNetwork");
  if (error === "desktop_take_control_first") return t("machines.deskTakeFirst");
  return t("machines.deskUnreachable");
}

/** The Project's desktop in the cloud. Opening this never turns it on; only the button or the bot does. */
export function CloudDesktop({ spaceId, projectId, session }: { spaceId: string; projectId: string; session: SessionCredentials }) {
  const [state, setState] = React.useState<DesktopReply | null>(null);
  const [problem, setProblem] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const act = React.useCallback(async (action: "status" | "start" | "stop" | "take" | "give") => {
    const reply = await cloudDesktop(spaceId, projectId, session, action).catch(() => ({ ok: false }) as DesktopReply);
    if (reply.ok) { setState(reply); if (action !== "status") setProblem(""); }
    else if (action !== "status") setProblem(desktopProblem(reply.error));
  }, [spaceId, projectId, session]);
  React.useEffect(() => {
    void act("status");
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") void act("status"); }, STATUS_MS);
    return () => clearInterval(timer);
  }, [act]);
  const call = React.useCallback((input?: Record<string, unknown>) => cloudDesktop(spaceId, projectId, session, "screen", input), [spaceId, projectId, session]);
  const press = (action: "start" | "stop" | "take" | "give") => { setBusy(true); void act(action).finally(() => setBusy(false)); };
  const mine = Boolean(state?.held_by && state.held_by === session.endUserId);
  return (
    <div className="n-stack" style={{ gap: 10 }}>
      <Rows>
        <Row title={t("machines.deskTitle")} sub={!state?.on ? t("machines.deskAbout") : mine ? t("machines.deskYours") : t("machines.deskCost", { credits: String(state.credits_per_hour ?? 15) })}>
          {state?.on && <Button size="small" tone="line" disabled={busy} onClick={() => press(mine ? "give" : "take")}>{mine ? t("machines.deskGive") : t("machines.deskTake")}</Button>}
          <Button size="small" tone="line" disabled={busy || !state} onClick={() => press(state?.on ? "stop" : "start")}>{state?.on ? t("machines.deskOff") : t("machines.deskOn")}</Button>
        </Row>
      </Rows>
      {problem && <Note role="status">{problem}</Note>}
      {state?.on && <MachineScreen spaceId={spaceId} botId={projectId} machineId="cloud-desktop" name={t("machines.deskTitle")} control={mine} session={session} call={call} problemText={desktopProblem} />}
    </div>
  );
}
