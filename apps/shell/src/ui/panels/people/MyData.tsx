"use client";

import * as React from "react";
import { exportMyProductData, previewMyProductMicroAppArchives, restoreMyProductMicroAppArchives, type ProductUserMicroAppArchivePreview, type ProductUserMicroAppArchiveSnapshot, type SessionCredentials } from "@/lib/api";
import { cancelAccountDeletion, downloadDataExport, getAccountDeletion, listDataExports, requestAccountDeletion, startDataExport, type DataExport } from "@/lib/api/data-export";
import { Button, More, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { count } from "../work/format";
import { readMyFile, total } from "./data-logic";
import { Problem, errorText, statusOf, useAct } from "./parts";

const MAX = 10 * 1024 * 1024;
const day = (value: string) => new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const STATE: Record<DataExport["status"], string> = { queued: "Getting ready", running: "Getting ready", ready: "Ready", failed: "Did not work. Make a new one.", expired: "Expired" };

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = name;
  document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Your copy of your data, putting it back, and closing the account. These belong to the person, not to the Space. */
export function MyData({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { rootId, slug, space } = useShell();
  const { confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const [file, setFile] = React.useState<{ name: string; apps: ProductUserMicroAppArchiveSnapshot[]; ignored: number; preview: ProductUserMicroAppArchivePreview | null } | null>(null);
  const [result, setResult] = React.useState("");
  const input = React.useRef<HTMLInputElement>(null);
  const exports = useLoad(() => listDataExports(rootId, session), [rootId]);
  const deletion = useLoad(() => getAccountDeletion(rootId, session), [rootId]);
  const list = exports.data?.data ?? [];
  const building = list.some((item) => item.status === "queued" || item.status === "running");
  const reloadExports = exports.reload;
  React.useEffect(() => {
    if (!building) return;
    const timer = window.setInterval(() => void reloadExports(), 4000);
    return () => window.clearInterval(timer);
  }, [building, reloadExports]);

  const make = (scope: DataExport["scope"]) => act(scope, async () => {
    await startDataExport(scope === "space" ? spaceId : rootId, session, scope);
    await reloadExports();
  }, "We are making your download. It can take a few minutes.");
  const fetchZip = (item: DataExport) => act(item.id, async () =>
    save(await downloadDataExport(rootId, session, item.id), `naelao-export-${item.created_at.slice(0, 10)}.zip`));
  const download = () => act("download", async () => {
    let data: Record<string, unknown>;
    try { data = await exportMyProductData(rootId, session); }
    catch (cause) { throw statusOf(cause) === 413 ? new Error("Your data is too big for one download. Nothing was saved. Write to us and we help.") : cause; }
    save(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }), `naelao-${slug}-my-data-${new Date().toISOString().slice(0, 10)}.json`);
  }, "Downloaded");
  const open = (picked: File | undefined) => {
    setFile(null); setResult("");
    if (picked) void act("open", async () => {
      if (picked.size > MAX) throw new Error("This file is over 10 MB, which is too big to put back here.");
      const found = readMyFile(await picked.text(), session.endUserId, spaceId);
      setFile({ name: picked.name, ...found, preview: found.apps.length ? await previewMyProductMicroAppArchives(spaceId, session, found.apps) : null });
    });
  };
  const adds = file?.preview?.results.reduce((sum, item) => sum + item.would_insert_rows, 0) ?? 0, keeps = file?.preview?.results.reduce((sum, item) => sum + item.would_preserve_rows, 0) ?? 0;
  const restore = () => file?.preview && act("restore", async () => {
    const { results } = await restoreMyProductMicroAppArchives(spaceId, session, file.preview!.preview_id, file.apps);
    setResult(`${count(total(Object.fromEntries(results.map((item, index) => [index, item.inserted_rows]))), "entry", "entries")} put back. What you already had was left alone.`);
    setFile(null);
  });
  const erase = () => confirm({ title: "Delete your account?", text: "Your account is deleted in 30 days. Until then you can change your mind here. After that your sign-ins, saved chats and settings are gone for good. Download your data first if you want a copy.", yes: "Delete my account", red: true, typeToConfirm: "DELETE", run: async () => {
    try { deletion.setData(await requestAccountDeletion(rootId, session)); } catch (cause) { throw new Error(errorText(cause, "Your account was not scheduled for deletion. Try again.")); }
  } });
  const keep = () => act("keep", async () => { await cancelAccountDeletion(rootId, session); await deletion.reload(); }, "Your account stays");
  const leaving = deletion.data?.status === "scheduled" || deletion.data?.status === "running";
  const admin = space?.role === "admin" || space?.role === "owner";
  return (
    <div className="n-stack">
      {leaving ? <Note tone="bad">{deletion.data?.status === "running" ? "Your account is being deleted now." : `Your account will be deleted on ${day(deletion.data!.execute_after!)}.`}</Note> : null}
      <Rows label="Your data">
        <Row title="Export my data" sub="Chats, files, memory, jobs and usage in a zip"><Button size="small" tone="line" busy={busy === "user"} onClick={() => void make("user")}>Export</Button></Row>
        {admin && spaceId ? <Row title="Export this Space" sub="Shared chats and files. Other people's private chats and memory are left out."><Button size="small" tone="line" busy={busy === "space"} onClick={() => void make("space")}>Export</Button></Row> : null}
        {list.filter((item) => item.status !== "expired").map((item) => <Row key={item.id} title={`${item.scope === "space" ? "Space" : "My data"}, ${day(item.created_at)}`}
          sub={item.status === "ready" && item.expires_at ? `Ready until ${day(item.expires_at)}` : STATE[item.status]}>
          {item.status === "ready" ? <Button size="small" tone="dark" busy={busy === item.id} onClick={() => void fetchZip(item)}>Download</Button> : null}
        </Row>)}
        <Row title="Download app data" sub="Your profile, chats and app data as one file you can put back"><Button size="small" tone="line" busy={busy === "download"} onClick={() => void download()}>Download</Button></Row>
        {leaving
          ? <Row title="Keep my account" sub="Stops the deletion">{deletion.data?.status === "scheduled" ? <Button size="small" tone="dark" busy={busy === "keep"} onClick={() => void keep()}>Keep it</Button> : null}</Row>
          : <Row title="Delete my account" sub="In 30 days, for every Space"><Button size="small" tone="red" onClick={erase}>Delete</Button></Row>}
      </Rows>
      <Problem>{error}</Problem>
      {result ? <Note tone="good">{result}</Note> : null}
      {spaceId ? <More title="Put app data back from a download" open={Boolean(file)}><div className="n-stack">
        <p className="n-grey">Adds what is missing in the apps you use here. It never replaces what you have and brings back no app, chat or access.</p>
        <input ref={input} type="file" accept="application/json,.json" hidden onChange={(event) => { open(event.target.files?.[0]); event.target.value = ""; }} />
        {file ? <><p>{file.name}: {file.preview ? `${count(adds, "entry", "entries")} to add, ${keeps.toLocaleString()} you already have.` : "it holds no app data for this Space."}{file.ignored ? ` ${count(file.ignored, "part")} for other Spaces is left out.` : ""}</p>
          <div className="n-line">{adds ? <Button tone="dark" size="small" busy={busy === "restore"} onClick={() => void restore()}>Put it back</Button> : null}<Button size="small" onClick={() => setFile(null)}>Cancel</Button></div></>
          : <div><Button size="small" tone="line" icon="upload" busy={busy === "open"} onClick={() => input.current?.click()}>Pick the file</Button></div>}
      </div></More> : null}
    </div>
  );
}
