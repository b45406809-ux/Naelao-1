"use client";
import * as React from "react";
import { API_URL, type SessionCredentials } from "@/lib/api";
import { ComputerScreen } from "@/components/ComputerScreen";
import { createTunnelEnrollment, listNamedTunnels, updateNamedTunnel, type NamedTunnel, type TunnelEnrollment } from "@/lib/api/businesses";

/** A computer signs in every 15 s; after 45 s without one it is not connected (the same rule the hub uses). */
const ONLINE_MS = 45_000;
const GRANT_DAYS = 90;
const NAME = /^[a-z][a-z0-9-]{1,62}$/;

/** D16.M11: the person's own computers. Add one (a one-use file and one command), see whether it is connected,
 * and revoke it. What it may touch is one folder, inside the sandbox on that computer. */
export function ConnectedComputers({ spaceId, projectId, session }: { spaceId: string; projectId: string; session: SessionCredentials }) {
  const [machines, setMachines] = React.useState<NamedTunnel[] | null>(null);
  const [name, setName] = React.useState("");
  const [folder, setFolder] = React.useState("");
  const [ticket, setTicket] = React.useState<{ ticket: TunnelEnrollment; folder: string; screen: boolean } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [screen, setScreen] = React.useState(false);
  const [viewing, setViewing] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState("");
  const creds = React.useMemo(() => ({ sessionToken: session.sessionToken, endUserId: session.endUserId }), [session.sessionToken, session.endUserId]);

  const refresh = React.useCallback(async () => {
    try { setMachines((await listNamedTunnels(spaceId, creds)).filter((machine) => machine.status !== "removed")); }
    catch { setMachines((known) => known ?? []); }
  }, [spaceId, creds]);
  React.useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const act = async (work: () => Promise<void>, failed: string) => {
    setBusy(true); setMessage("");
    try { await work(); await refresh(); }
    catch { setMessage(failed); }
    finally { setBusy(false); }
  };

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    const path = folder.trim();
    if (!NAME.test(name) || !/^(?:\/|[A-Za-z]:[\\/])/.test(path) || path === "/") {
      setMessage("Use a short lowercase name, and the full path of one folder (not the whole disk)."); return;
    }
    void act(async () => {
      const made = await createTunnelEnrollment(spaceId, creds, { name, grants: [{
        id: `grant-${crypto.randomUUID()}`, actorId: session.endUserId, projectId, expiresAt: Date.now() + GRANT_DAYS * 86_400_000,
        roots: [{ path, access: "readwrite" }], commands: [], shellAccess: "sandboxed", externalUse: ["capability"], inference: false, ...(screen ? { screen: "control" as const } : {}) }] });
      setTicket({ ticket: made, folder: path, screen });
      setName(""); setFolder("");
    }, "Could not add the computer. Only an owner or admin can, and each name can be used once.");
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(ticket!.ticket)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url; link.download = "naelao-ticket.json"; link.click();
    URL.revokeObjectURL(url);
  };

  const hub = API_URL.replace(/\/v1\/?$/, "").replace(/\/$/, "");
  const quoted = (value: string) => `"${value.replace(/["\\$`]/g, "\\$&")}"`;
  const command = ticket && `naelao-bridge login --url ${hub} --name ${ticket.ticket.name} --enrollment-file naelao-ticket.json --allow-dir ${quoted(ticket.folder)} --allow-sandboxed-shell${ticket.screen ? " --allow-control" : ""} && naelao-bridge connect --name ${ticket.ticket.name}`;

  return (
    <section aria-label="Your own computers" style={{ marginBottom: 16, fontSize: 13 }}>
      <div className="section-label" style={{ marginTop: 0 }}>Your own computers</div>
      <p style={{ color: "var(--text2)", margin: "0 0 8px" }}>
        Let bots in this project work in one folder on a computer of yours. It needs the Naelao connector
        (<code>@naelao/bridge</code>) installed. To run commands there, this project&apos;s execution level must be 6 (project settings).
      </p>
      {machines === null ? <p role="status">Loading your computers…</p> : machines.length === 0
        ? <p style={{ color: "var(--text2)" }}>No computer connected yet.</p>
        : <ul style={{ listStyle: "none", padding: 0, margin: "0 0 8px", display: "grid", gap: 6 }}>
          {machines.map((machine) => {
            const state = machine.status === "revoked" ? "Revoked" : machine.heartbeatAt && Date.now() - machine.heartbeatAt < ONLINE_MS ? "Online" : "Offline";
            const roots = machine.grants.flatMap((grant) => grant.roots.map((root) => root.path));
            // Screen access is the owner's alone, and only where the computer was added with it.
            const sees = machine.ownerId === session.endUserId ? machine.grants.find((grant) => grant.actorId === session.endUserId && grant.screen)?.screen : undefined;
            return (
              <li key={machine.machineId} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <strong>{machine.name}</strong>
                <span aria-label={`${machine.name} is ${state.toLowerCase()}`}>{state}</span>
                <span style={{ color: "var(--text2)", flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{roots.join(", ")}</span>
                {sees && state === "Online" && viewing !== machine.machineId &&
                  <button type="button" className="btn btn-secondary btn-sm" aria-label={`View screen of ${machine.name}`} onClick={() => setViewing(machine.machineId)}>View screen</button>}
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                  aria-label={`${machine.status === "revoked" ? "Remove" : "Revoke"} ${machine.name}`}
                  onClick={() => void act(async () => { await updateNamedTunnel(spaceId, machine.machineId, machine.status === "revoked" ? "remove" : "revoke", creds); },
                    "Could not change that computer. Only an owner or admin can.")}>
                  {machine.status === "revoked" ? "Remove" : "Revoke"}
                </button>
                {sees && state === "Online" && viewing === machine.machineId && <div style={{ flexBasis: "100%" }}>
                  <ComputerScreen spaceId={spaceId} projectId={projectId} machineId={machine.machineId} name={machine.name}
                    control={sees === "control"} session={session} onClose={() => setViewing(null)} />
                </div>}
              </li>
            );
          })}
        </ul>}
      <form onSubmit={add} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label style={{ display: "grid", gap: 4 }}>Computer name
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="office-laptop" maxLength={63} />
        </label>
        <label style={{ display: "grid", gap: 4, flex: 1, minWidth: 200 }}>Folder bots may use
          <input value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="/home/me/projects" maxLength={1024} />
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", flexBasis: "100%" }}>
          <input type="checkbox" checked={screen} onChange={(event) => setScreen(event.target.checked)} />
          Also let me and my bots see the screen and use the mouse and keyboard
        </label>
        <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !name || !folder}>Add computer</button>
      </form>
      {command && <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
        <p style={{ margin: 0, fontSize: 12, color: "var(--text2)" }}>The computer needs Node 22. Install the program once with <code>npm install -g @naelao/bridge</code>.</p>
          <p style={{ margin: 0 }}>1. Download the one-use file to that computer. 2. In the same place, set a passphrase in <code>NAELAO_BRIDGE_KEY_PASSPHRASE</code> and run:</p>
        <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: "start" }} onClick={download}>Download the file</button>
        <pre aria-label="Connect command" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>{command}</pre>
        <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: "start" }} onClick={() => void navigator.clipboard.writeText(command).then(() => setMessage("Copied."))}>Copy command</button>
      </div>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
