"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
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

const refused = "Only an owner or admin can do this. If you are one, try again in a moment.";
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
    try { await updateNamedTunnel(spaceId, machine.machineId, action, session); } catch (cause) { throw new Error(plainError(cause, refused)); }
    await reload();
    say(action === "revoke" ? t("t.isDisconnected", { name: machine.name }) : t("t.isRemoved", { name: machine.name }));
  };
  return (
    <div className="n-stack">
      {data.length === 0 ? (short || !canManage) && <Empty title="No computer connected">Bots can work in one folder of a computer you connect here.{!canManage && " Ask an owner or admin to add one."}</Empty> : (
        <Rows>{data.map((machine) => {
          const state = machineState(machine, now);
          const sees = screenGrant(machine, session.endUserId, botId);
          const users = [...new Set(machine.grants.map((grant) => grant.projectId ? botById(grant.projectId)?.name : "All bots").filter(Boolean))].join(", ");
          const ends = Math.min(...machine.grants.map((grant) => grant.expiresAt));
          const paths = folders(machine).join(", ");
          const screenBot = sees?.projectId ?? botId;
          return (
            <React.Fragment key={machine.machineId}>
              <Row lead={<LetterAvatar name={machine.name} size={30} color={state === "online" ? undefined : "var(--slate)"} />} title={machine.name}
                sub={<>{paths ? `Bots see ${paths} only` : "No folder is shared"}{!short && users ? `. For ${users}` : ""}{!short && state !== "online" && machine.heartbeatAt ? `. Last seen ${when(machine.heartbeatAt)}` : ""}{!short && Number.isFinite(ends) && state !== "disconnected" ? `. Access ends ${new Date(ends).toLocaleDateString(dateLocale())}` : ""}</>}>
                <Pill tone={state === "online" ? "green" : undefined}>{state === "online" ? "Online" : state === "offline" ? "Offline" : "Disconnected"}</Pill>
                {!short && sees && screenBot && state === "online" && viewing !== machine.machineId && <Button size="small" aria-label={`See screen of ${machine.name}`} onClick={() => setViewing(machine.machineId)}>See screen</Button>}
                {!short && canManage && (state === "disconnected"
                  ? <Button size="small" tone="line" aria-label={`Remove ${machine.name}`} onClick={() => void change(machine, "remove").catch((cause: unknown) => say(plainError(cause)))}>Remove</Button>
                  : <Button size="small" tone="line" aria-label={`Disconnect ${machine.name}`} onClick={() => confirm({ title: `Disconnect ${machine.name}?`, text: "Bots working there stop. To use it again you add it again.", yes: "Disconnect", no: "Keep it", red: true, run: () => change(machine, "revoke") })}>Disconnect</Button>)}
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
    } catch (cause) { setError(plainError(cause, "The computer could not be added. Each name can be used once, and only an owner or admin can add one.")); }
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
    return (
      <div className="n-stack" style={box}>
        <strong>Connect {made.ticket.name}</strong>
        {over ? <Note tone="warn">This file no longer works. Make a new one.</Note> : <>
          <span>1. Save this file on that computer.</span>
          <span><Button tone="line" icon="download" onClick={download}>Download the file</Button></span>
          <span>2. In the same place, set a passphrase in <code>NAELAO_BRIDGE_KEY_PASSPHRASE</code> and run this.</span>
          <CopyBox label="Connect command" text={connectCommand(API_URL, made.ticket, made.folder, made.screen)} />
          <span className="n-small n-grey">Works once, until {new Date(made.ticket.expiresAt).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" })}. Bots only see the folder you picked.</span>
          <More title="First time on that computer"><span className="n-grey">It needs Node 22. Then install the Naelao program once.</span><CopyBox label="Install command" text="npm install -g @naelao/bridge" /></More></>}
        <span><Button size="small" tone="soft" onClick={() => setMade(null)}>{over ? "Make a new one" : "Done"}</Button></span>
      </div>
    );
  }
  return (
    <form className="n-stack" style={box} onSubmit={(event) => void add(event)}>
      <span><strong>{first ? "Connect a computer" : "Connect another"}</strong><br /><span className="n-grey">Name it and pick the one folder your bots may use. You get a command to run on it.</span></span>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: 12 }}>
        <Field label="Name"><Input value={name} maxLength={63} placeholder="Office laptop" onChange={(event) => setName(event.target.value)} /></Field>
        <Field label="Folder"><Input value={folder} maxLength={1024} placeholder="/Users/jo/Quotes" onChange={(event) => setFolder(event.target.value)} /></Field>
        {!botId && <Field label="Bot that may use it"><BotSelect label="Bot that may use it" value={user} onChange={setPicked} /></Field>}
      </div>
      <span className="n-line"><Switch on={screen} onChange={setScreen} label="Let me and this bot see the screen and use the mouse and keyboard" /><span>See the screen, use mouse and keyboard</span></span>
      {level < 6 && <span className="n-small n-grey">This bot can read and change files there. To run programs too, its work level must be 6 in its settings.</span>}
      {error && <Note tone="bad">{error}</Note>}
      <span><Button type="submit" tone="dark" busy={busy} disabled={!name.trim() || !folder.trim()}>Get the command</Button></span>
    </form>
  );
}
