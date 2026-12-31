"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import {
  importSpaceSharedExtension, installSpaceSharedExtension, previewSpaceSharedExtensionImport, previewSpaceSharedExtensionInstall,
  type SharedFilesystemGrant, type SpaceSharedExtensionImportReview, type SpaceSharedExtensionInstallReview,
} from "@/lib/api";
import { Button, Dialog, Failed, Field, Input, Loading, More, Note, Row, Rows, Select, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { useAct, type Scope } from "../bots/parts";
import { asksFor, nameOfAddon, needsReview } from "./addons";
import { FolderPicker } from "./Question";

export interface AddonAsk { id: string; name: string; version?: string | undefined; digest?: string | undefined; folders: SharedFilesystemGrant[] }
type Known = ReadonlyArray<{ id: string; name: string }>;

/** What an add-on asks for, before it is added. Made-by-Naelao ones that ask for nothing are added from the card. */
export function InstallDialog({ spaceId, session, addon, known, onClose, onDone }: Scope & { addon: AddonAsk; known: Known; onClose: () => void; onDone: () => Promise<void> }) {
  return <Dialog title={`Add ${addon.name}?`} onClose={onClose} wide><Install spaceId={spaceId} session={session} addon={addon} known={known} onDone={async () => { await onDone(); onClose(); }} onCancel={onClose} /></Dialog>;
}

export function Install({ spaceId, session, addon, known, onDone, onCancel }: Scope & { addon: AddonAsk; known: Known; onDone: () => Promise<void>; onCancel: () => void }) {
  const { busy, error, act } = useAct();
  const [folders, setFolders] = React.useState<SharedFilesystemGrant[]>([]);
  // A part it needs is checked and added on its own first.
  const [part, setPart] = React.useState<AddonAsk | null>(null);
  const load = useLoad<SpaceSharedExtensionInstallReview | null>(async () => {
    if (!addon.version) return null;
    const review = await previewSpaceSharedExtensionInstall(spaceId, addon.id, session, addon.version, folders);
    if (review.extension_id !== addon.id || review.version !== addon.version || (addon.digest && review.requested_package.manifest_sha256 !== addon.digest)) throw new Error("The add-on changed while you were looking. Close this and try again.");
    return review;
  }, [spaceId, session, addon.id, addon.version, addon.digest, folders]);
  const review = load.data;
  if (part) return <><p className="n-grey">{addon.name} needs {part.name} first.</p><Install spaceId={spaceId} session={session} addon={part} known={known} onCancel={() => setPart(null)} onDone={async () => { setPart(null); await load.reload(); }} /></>;
  if (load.error) return <Failed onRetry={() => void load.reload()}>{load.error}</Failed>;
  if (addon.version && !review) return <Loading />;
  const asks = review ? asksFor(review.requested_package) : [];
  const wanted = review?.requested_package.shared_filesystem ?? addon.folders;
  const missing = review?.dependency_packages.filter((item) => item.installed_state !== "installed_exact") ?? [];
  const ready = review ? review.ready_to_install && Boolean(review.review_token) && !load.loading : !addon.version;
  const add = () => act("add", async () => {
    if (review?.review_expires_at && review.review_expires_at <= Date.now()) { await load.reload(); throw new Error("That took a while, so we checked it again. Look once more, then add it."); }
    await installSpaceSharedExtension(spaceId, addon.id, session, folders, addon.version, review?.review_token);
    await onDone();
  }, t("t.isAdded", { name: addon.name }));
  return (
    <div className="n-stack">
      {asks.length ? <div><p>It wants to:</p><ul style={{ margin: "4px 0 0", paddingInlineStart: 20 }}>{asks.map((ask) => <li key={ask}>{ask}</li>)}</ul></div> : <p>It asks for no special access.</p>}
      {(review?.requested_package.business_actions?.length ?? 0) > 0 && <Rows label="What it adds for bots and people">{review!.requested_package.business_actions!.map(({ action }) => <Row key={action.id} title={action.name} sub={`${action.description}${action.effects === "read_only" ? " Only looks." : " Changes data."}`} />)}</Rows>}
      {(review?.requested_package.connections.length ?? 0) > 0 && <Rows label="Accounts to connect after">{review!.requested_package.connections.map((item) => <Row key={item.id} title={item.provider} sub={`${item.purpose}${item.required ? "" : " (if you like)"}`} />)}</Rows>}
      {wanted.length > 0 && <FolderPicker asked={wanted} chosen={folders} disabled={Boolean(busy)} onChange={setFolders} />}
      {missing.length > 0 && <Rows label="Needs these first">{missing.map((item) => { const name = nameOfAddon(item.extension_id, known); return (
        <Row key={item.extension_id} title={name} sub={item.installed_state === "installed_disabled" ? "It is paused. Turn it on first." : item.installed_state === "pin_conflict" ? "Another version is in use. Update that one first." : `Version ${item.version}`}>
          {item.installed_state === "install_required" && item.installable && <Button size="small" tone="line" onClick={() => setPart({ id: item.extension_id, name, version: item.version, digest: item.manifest_sha256, folders: item.shared_filesystem })}>Look at it</Button>}
        </Row>); })}</Rows>}
      {(review?.unavailable_dependencies.length ?? 0) > 0 && <Note tone="warn">It needs {review!.unavailable_dependencies.map((item) => nameOfAddon(item.extension_id, known)).join(", ")}, which isn&apos;t in this Space. Bring it over from another Space first.</Note>}
      {review && !review.ready_to_install && !missing.length && !review.unavailable_dependencies.length && <Note tone="warn">It can&apos;t be added yet. The parts it needs don&apos;t fit together here.</Note>}
      {review && <More title="Who made it"><p className="n-small n-grey">Version {review.version}, made by {review.requested_package.publisher_id}. Its seal was checked. All bots in this Space can use it, and it keeps its own data apart.</p></More>}
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-dialog-end"><Button onClick={onCancel}>Not now</Button><Button tone="dark" busy={busy === "add"} disabled={!ready} onClick={() => void add()}>Add it</Button></div>
    </div>
  );
}

/** Adds straight from the card when there is nothing to look at, else opens the dialog. */
export function useInstall({ spaceId, session, known, onDone }: Scope & { known: Known; onDone: () => Promise<void> }) {
  const { say } = useFeedback();
  const { busy, error, act } = useAct();
  const [open, setOpen] = React.useState<AddonAsk | null>(null);
  const start = (addon: AddonAsk) => {
    if (needsReview({ requested_shared_filesystem: addon.folders, ...(addon.version ? { version: addon.version } : {}) })) return setOpen(addon);
    void act(addon.id, async () => { await installSpaceSharedExtension(spaceId, addon.id, session); await onDone(); say(t("t.isAdded", { name: addon.name })); });
  };
  return { busy, error, start, dialog: open && <InstallDialog spaceId={spaceId} session={session} addon={open} known={known} onClose={() => setOpen(null)} onDone={onDone} /> };
}

/** Copies an add-on another of the person's Spaces already has. It is not switched on by this. */
export function BringOver({ spaceId, session, wanted, known, onDone }: Scope & { wanted?: { id: string; version: string; digest?: string | undefined }; known: Known; onDone: () => Promise<void> }) {
  const { spaces } = useShell();
  const { busy, error, act } = useAct();
  const others = spaces.filter((item) => item.id !== spaceId && item.space_status === "active" && item.role !== "member");
  const [from, setFrom] = React.useState("");
  const [id, setId] = React.useState(wanted?.id ?? ""), [version, setVersion] = React.useState(wanted?.version ?? "");
  const [review, setReview] = React.useState<SpaceSharedExtensionImportReview | null>(null);
  if (!others.length) return <p className="n-grey">You can bring over an add-on once you run another Space that has it.</p>;
  const check = () => act("check", async () => {
    const next = await previewSpaceSharedExtensionImport(spaceId, from, id.trim(), version.trim(), session, wanted?.digest);
    const root = next.packages.find((item) => item.extension_id === id.trim());
    if (!root || root.version !== version.trim() || (wanted?.digest && root.manifest_sha256 !== wanted.digest)) throw new Error("That Space doesn't have this exact version. Pick another Space.");
    setReview(next);
  });
  const bring = () => act("bring", async () => {
    if (!review || review.expires_at <= Date.now()) { setReview(null); throw new Error("That took a while. Check it again first."); }
    await importSpaceSharedExtension(spaceId, review, session);
    setReview(null); await onDone();
  }, "It is in this Space now. Add it from the list.");
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void (review ? bring() : check()); }}>
      <Field label="From"><Select value={from} onChange={(event) => { setFrom(event.target.value); setReview(null); }}><option value="">Choose a Space</option>{others.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
      {!wanted && <><Field label="Add-on" hint="Its short name, as its maker gave it."><Input value={id} placeholder="ext_stock_list" onChange={(event) => { setId(event.target.value); setReview(null); }} /></Field>
        <Field label="Version"><Input value={version} placeholder="1.2.3" onChange={(event) => { setVersion(event.target.value); setReview(null); }} /></Field></>}
      {review && <Rows label="This comes over">{review.packages.map((item) => <Row key={`${item.extension_id}${item.version}`} title={nameOfAddon(item.extension_id, known)} sub={`Version ${item.version}, made by ${item.publisher_id}`} />)}</Rows>}
      {error && <Note tone="bad">{error}</Note>}
      <span><Button type="submit" tone={review ? "dark" : "line"} busy={Boolean(busy)} disabled={!from || !id.trim() || !version.trim()}>{review ? "Bring it over" : "Check it"}</Button></span>
    </form>
  );
}
