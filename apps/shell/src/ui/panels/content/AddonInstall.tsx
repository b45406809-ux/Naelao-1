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
import { t as st } from "@/lib/i18n/screens/content";

export interface AddonAsk { id: string; name: string; version?: string | undefined; digest?: string | undefined; folders: SharedFilesystemGrant[] }
type Known = ReadonlyArray<{ id: string; name: string }>;

/** What an add-on asks for, before it is added. Made-by-Naelao ones that ask for nothing are added from the card. */
export function InstallDialog({ spaceId, session, addon, known, onClose, onDone }: Scope & { addon: AddonAsk; known: Known; onClose: () => void; onDone: () => Promise<void> }) {
  return <Dialog title={st("content.install.title", { name: addon.name })} onClose={onClose} wide><Install spaceId={spaceId} session={session} addon={addon} known={known} onDone={async () => { await onDone(); onClose(); }} onCancel={onClose} /></Dialog>;
}

export function Install({ spaceId, session, addon, known, onDone, onCancel }: Scope & { addon: AddonAsk; known: Known; onDone: () => Promise<void>; onCancel: () => void }) {
  const { busy, error, act } = useAct();
  const [folders, setFolders] = React.useState<SharedFilesystemGrant[]>([]);
  // A part it needs is checked and added on its own first.
  const [part, setPart] = React.useState<AddonAsk | null>(null);
  const load = useLoad<SpaceSharedExtensionInstallReview | null>(async () => {
    if (!addon.version) return null;
    const review = await previewSpaceSharedExtensionInstall(spaceId, addon.id, session, addon.version, folders);
    if (review.extension_id !== addon.id || review.version !== addon.version || (addon.digest && review.requested_package.manifest_sha256 !== addon.digest)) throw new Error(st("content.install.changedWhile"));
    return review;
  }, [spaceId, session, addon.id, addon.version, addon.digest, folders]);
  const review = load.data;
  if (part) return <><p className="n-grey">{st("content.install.needsFirst", { name: addon.name, part: part.name })}</p><Install spaceId={spaceId} session={session} addon={part} known={known} onCancel={() => setPart(null)} onDone={async () => { setPart(null); await load.reload(); }} /></>;
  if (load.error) return <Failed onRetry={() => void load.reload()}>{load.error}</Failed>;
  if (addon.version && !review) return <Loading />;
  const asks = review ? asksFor(review.requested_package) : [];
  const wanted = review?.requested_package.shared_filesystem ?? addon.folders;
  const missing = review?.dependency_packages.filter((item) => item.installed_state !== "installed_exact") ?? [];
  const ready = review ? review.ready_to_install && Boolean(review.review_token) && !load.loading : !addon.version;
  const add = () => act("add", async () => {
    if (review?.review_expires_at && review.review_expires_at <= Date.now()) { await load.reload(); throw new Error(st("content.install.expired")); }
    await installSpaceSharedExtension(spaceId, addon.id, session, folders, addon.version, review?.review_token);
    await onDone();
  }, t("t.isAdded", { name: addon.name }));
  return (
    <div className="n-stack">
      {asks.length ? <div><p>{st("content.install.wants")}</p><ul style={{ margin: "4px 0 0", paddingInlineStart: 20 }}>{asks.map((ask) => <li key={ask}>{ask}</li>)}</ul></div> : <p>{st("content.install.noAccess")}</p>}
      {(review?.requested_package.business_actions?.length ?? 0) > 0 && <Rows label={st("content.install.adds")}>{review!.requested_package.business_actions!.map(({ action }) => <Row key={action.id} title={action.name} sub={`${action.description} ${action.effects === "read_only" ? st("content.install.onlyLooks") : st("content.install.changesData")}`} />)}</Rows>}
      {(review?.requested_package.connections.length ?? 0) > 0 && <Rows label={st("content.install.accountsAfter")}>{review!.requested_package.connections.map((item) => <Row key={item.id} title={item.provider} sub={item.required ? item.purpose : st("content.install.optional", { purpose: item.purpose })} />)}</Rows>}
      {wanted.length > 0 && <FolderPicker asked={wanted} chosen={folders} disabled={Boolean(busy)} onChange={setFolders} />}
      {missing.length > 0 && <Rows label={st("content.install.needsThese")}>{missing.map((item) => { const name = nameOfAddon(item.extension_id, known); return (
        <Row key={item.extension_id} title={name} sub={item.installed_state === "installed_disabled" ? st("content.install.isPaused") : item.installed_state === "pin_conflict" ? st("content.install.conflict") : st("content.versionNumber", { version: item.version })}>
          {item.installed_state === "install_required" && item.installable && <Button size="small" tone="line" onClick={() => setPart({ id: item.extension_id, name, version: item.version, digest: item.manifest_sha256, folders: item.shared_filesystem })}>{st("content.install.look")}</Button>}
        </Row>); })}</Rows>}
      {(review?.unavailable_dependencies.length ?? 0) > 0 && <Note tone="warn">{st("content.install.unavailable", { list: review!.unavailable_dependencies.map((item) => nameOfAddon(item.extension_id, known)).join(", ") })}</Note>}
      {review && !review.ready_to_install && !missing.length && !review.unavailable_dependencies.length && <Note tone="warn">{st("content.install.noFit")}</Note>}
      {review && <More title={st("content.install.whoMade")}><p className="n-small n-grey">{st("content.install.sealed", { version: review.version, publisher: review.requested_package.publisher_id })}</p></More>}
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-dialog-end"><Button onClick={onCancel}>{st("content.notNow")}</Button><Button tone="dark" busy={busy === "add"} disabled={!ready} onClick={() => void add()}>{st("content.addIt")}</Button></div>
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
  if (!others.length) return <p className="n-grey">{st("content.bring.need")}</p>;
  const check = () => act("check", async () => {
    const next = await previewSpaceSharedExtensionImport(spaceId, from, id.trim(), version.trim(), session, wanted?.digest);
    const root = next.packages.find((item) => item.extension_id === id.trim());
    if (!root || root.version !== version.trim() || (wanted?.digest && root.manifest_sha256 !== wanted.digest)) throw new Error(st("content.bring.noVersion"));
    setReview(next);
  });
  const bring = () => act("bring", async () => {
    if (!review || review.expires_at <= Date.now()) { setReview(null); throw new Error(st("content.bring.again")); }
    await importSpaceSharedExtension(spaceId, review, session);
    setReview(null); await onDone();
  }, st("content.bring.done"));
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void (review ? bring() : check()); }}>
      <Field label={st("content.bring.from")}><Select value={from} onChange={(event) => { setFrom(event.target.value); setReview(null); }}><option value="">{st("content.bring.chooseSpace")}</option>{others.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
      {!wanted && <><Field label={st("content.bring.addon")} hint={st("content.bring.shortName")}><Input value={id} placeholder="ext_stock_list" onChange={(event) => { setId(event.target.value); setReview(null); }} /></Field>
        <Field label={st("content.version")}><Input value={version} placeholder="1.2.3" onChange={(event) => { setVersion(event.target.value); setReview(null); }} /></Field></>}
      {review && <Rows label={st("content.bring.comes")}>{review.packages.map((item) => <Row key={`${item.extension_id}${item.version}`} title={nameOfAddon(item.extension_id, known)} sub={st("content.versionMadeBy", { version: item.version, publisher: item.publisher_id })} />)}</Rows>}
      {error && <Note tone="bad">{error}</Note>}
      <span><Button type="submit" tone={review ? "dark" : "line"} busy={Boolean(busy)} disabled={!from || !id.trim() || !version.trim()}>{review ? st("content.bring.over") : st("content.bring.check")}</Button></span>
    </form>
  );
}
