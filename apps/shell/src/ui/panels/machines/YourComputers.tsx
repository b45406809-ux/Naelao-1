"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/machines";
import * as React from "react";
import { API_URL, type SessionCredentials } from "@/lib/api";
import { createTunnelEnrollment, listNamedTunnels, updateNamedTunnel, type NamedTunnel, type TunnelEnrollment } from "@/lib/api/businesses";
import { LetterAvatar } from "../../avatar";
import { Button, Empty, Failed, Field, Input, Loading, More, Note, Pill, Row, Rows, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { GRANT_DAYS, checkMachine, connectCommand, forBot, machineName, machineState, screenGrant, when } from "./machines";
import { MachineScreen } from "./Screen";
import { BotSelect, CopyBox, useCanManage, useEvery, useNow } from "./shared";

export function useMachines(spaceId: string, session: SessionCredentials, botId?: string) {
  const load = useLoad(async () => (await listNamedTunnels(spaceId, session)).filter((machine) => machine.status !== "removed"), [spaceId, session]);
  useEvery(5_000, () => void load.reload());
  return { ...load, data: load.data?.filter((machine) => forBot(machine, botId)) ?? null };
}

const folders = (machine: NamedTunnel) => [...new Set(machine.grants.flatMap((grant) => grant.roots.map((root) => root.path)))];

/** The person's own computers: what is connected, what bots see there, and adding or disconnecting one. */
export function YourComputers({ spaceId, session, botId, short }: { spaceId: string; session: SessionCredentials; botId?: string | undefined; short?: boolean }) {
  const { say, confirm } = useFeedback();
  const { botById } = useShell();
  const canManage = useCanManage();
  const now = useNow();
  const { data, error, reload } = useMachines(spaceId, session, botId);
  const [viewing, setViewing] = React.useState<string | null>(null);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const change = async (machine: NamedTunnel, action: "revoke" | "remove") => {
    try { await updateNamedTunnel(spaceId, machine.machineId, action, session); } catch (cause) { throw new Error(plainError(cause, st("machines.ownerOnlyComputer"))); }
    await reload();
    say(action === "revoke" ? t("t.isDisconnected", { name: machine.name }) : t("t.isRemoved", { name: machine.name }));
  };
  return (
    <div className="n-stack">
      {data.length === 0 ? (short || !canManage) && <Empty title={st("machines.noComputerTitle")}>{st("machines.noComputerText")}{!canManage && ` ${st("machines.askOwnerAdd")}`}</Empty> : (
        <Rows>{data.map((machine) => {
          const state = machineState(machine, now);
          const sees = screenGrant(machine, session.endUserId, botId);
          const users = [...new Set(machine.grants.map((grant) => grant.projectId ? botById(grant.projectId)?.name : st("machines.allBots")).filter(Boolean))].join(", ");
          const ends = Math.min(...machine.grants.map((grant) => grant.expiresAt));
          const paths = folders(machine).join(", ");
          const screenBot = sees?.projectId ?? botId;
          return (
            <React.Fragment key={machine.machineId}>
              <Row lead={<LetterAvatar name={machine.name} size={30} color={state === "online" ? undefined : "var(--slate)"} />} title={machine.name}
                sub={<>{paths ? st("machines.botsSee", { paths }) : st("machines.noFolderShared")}{!short && users ? `. ${st("machines.forUsers", { users })}` : ""}{!short && state !== "online" && machine.heartbeatAt ? `. ${st("machines.lastSeen", { time: when(machine.heartbeatAt) })}` : ""}{!short && Number.isFinite(ends) && state !== "disconnected" ? `. ${st("machines.accessEnds", { date: new Date(ends).toLocaleDateString(dateLocale()) })}` : ""}</>}>
                <Pill tone={state === "online" ? "green" : undefined}>{state === "online" ? st("machines.online") : state === "offline" ? st("machines.offline") : st("machines.disconnected")}</Pill>
                {!short && sees && screenBot && state === "online" && viewing !== machine.machineId && <Button size="small" aria-label={st("machines.seeScreenOf", { name: machine.name })} onClick={() => setViewing(machine.machineId)}>{st("machines.seeScreen")}</Button>}
                {!short && canManage && (state === "disconnected"
                  ? <Button size="small" tone="line" aria-label={st("machines.removeName", { name: machine.name })} onClick={() => void change(machine, "remove").catch((cause: unknown) => say(plainError(cause)))}>{st("machines.remove")}</Button>
                  : <Button size="small" tone="line" aria-label={st("machines.disconnectName", { name: machine.name })} onClick={() => confirm({ title: st("machines.disconnectNameTitle", { name: machine.name }), text: st("machines.disconnectComputerText"), yes: st("machines.disconnect"), no: st("machines.keepIt"), red: true, run: () => change(machine, "revoke") })}>{st("machines.disconnect")}</Button>)}
              </Row>
              {viewing === machine.machineId && sees && screenBot && state === "online" && <div style={{ padding: "12px 0" }}><MachineScreen spaceId={spaceId} botId={screenBot} machineId={machine.machineId} name={machine.name} control={sees.screen === "control"} session={session} onClose={() => setViewing(null)} /></div>}
            </React.Fragment>
          );
        })}</Rows>)}
      {!short && canManage && <AddComputer spaceId={spaceId} session={session} botId={botId} first={data.length === 0} onAdded={reload} />}
    </div>
  );
}

function AddComputer({ spaceId, session, botId, first, onAdded }: { spaceId: string; session: SessionCredentials; botId?: string | undefined; first: boolean; onAdded: () => Promise<void> }) {
  const { bots, spaceBot, botById } = useShell();
  const [name, setName] = React.useState("");
  const [folder, setFolder] = React.useState("");
  const [picked, setPicked] = React.useState("");
  const [screen, setScreen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [made, setMade] = React.useState<{ ticket: TunnelEnrollment; folder: string; screen: boolean } | null>(null);
  const user = botId ?? (picked || bots[0]?.id || spaceBot?.id || "");
  const level = botById(user)?.execution_ceiling ?? 5;
  const now = useNow();

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    const wrong = checkMachine(name, folder);
    setError(wrong ?? "");
    if (wrong || !user) return;
    setBusy(true);
    try {
      const path = folder.trim();
      const ticket = await createTunnelEnrollment(spaceId, session, { name: machineName(name), grants: [{
        id: `grant-${crypto.randomUUID()}`, actorId: session.endUserId, projectId: user, expiresAt: Date.now() + GRANT_DAYS * 86_400_000,
        roots: [{ path, access: "readwrite" }], commands: [], shellAccess: "sandboxed", externalUse: ["capability"], inference: false, ...(screen ? { screen: "control" as const } : {}) }] });
      setMade({ ticket, folder: path, screen });
      setName(""); setFolder(""); setScreen(false);
      void onAdded();
    } catch (cause) { setError(plainError(cause, st("machines.computerAddFailed"))); }
    finally { setBusy(false); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(made!.ticket)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url; link.download = "naelao-ticket.json"; link.click();
    URL.revokeObjectURL(url);
  };
  const box: React.CSSProperties = { padding: "16px 18px", border: "1px dashed var(--faint)", borderRadius: 22 };

  if (made) {
    const over = made.ticket.expiresAt <= now;
    const [runBefore, runAfter] = st("machines.stepRun", { variable: "\u0000" }).split("\u0000");
    return (
      <div className="n-stack" style={box}>
        <strong>{st("machines.connectName", { name: made.ticket.name })}</strong>
        {over ? <Note tone="warn">{st("machines.fileExpired")}</Note> : <>
          <span>{st("machines.stepSave")}</span>
          <span><Button tone="line" icon="download" onClick={download}>{st("machines.downloadFile")}</Button></span>
          <span>{runBefore}<code>NAELAO_BRIDGE_KEY_PASSPHRASE</code>{runAfter}</span>
          <CopyBox label={st("machines.connectCommand")} text={connectCommand(API_URL, made.ticket, made.folder, made.screen)} />
          <span className="n-small n-grey">{st("machines.worksOnce", { time: new Date(made.ticket.expiresAt).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" }) })}</span>
          <More title={st("machines.firstTime")}><span className="n-grey">{st("machines.needsNode")}</span><CopyBox label={st("machines.installCommand")} text="npm install -g @naelao/bridge" /></More></>}
        <span><Button size="small" tone="soft" onClick={() => setMade(null)}>{over ? st("machines.makeNewOne") : st("machines.done")}</Button></span>
      </div>
    );
  }
  return (
    <form className="n-stack" style={box} onSubmit={(event) => void add(event)}>
      <span><strong>{first ? st("machines.connectComputer") : st("machines.connectAnotherComputer")}</strong><br /><span className="n-grey">{st("machines.nameAndPick")}</span></span>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: 12 }}>
        <Field label={st("machines.name")}><Input value={name} maxLength={63} placeholder={st("machines.officeLaptop")} onChange={(event) => setName(event.target.value)} /></Field>
        <Field label={st("machines.folder")}><Input value={folder} maxLength={1024} placeholder="/Users/jo/Quotes" onChange={(event) => setFolder(event.target.value)} /></Field>
        {!botId && <Field label={st("machines.botMayUse")}><BotSelect label={st("machines.botMayUse")} value={user} onChange={setPicked} /></Field>}
      </div>
      <span className="n-line"><Switch on={screen} onChange={setScreen} label={st("machines.screenSwitch")} /><span>{st("machines.seeAndUse")}</span></span>
      {level < 6 && <span className="n-small n-grey">{st("machines.workLevel")}</span>}
      {error && <Note tone="bad">{error}</Note>}
      <span><Button type="submit" tone="dark" busy={busy} disabled={!name.trim() || !folder.trim()}>{st("machines.getCommand")}</Button></span>
    </form>
  );
}
