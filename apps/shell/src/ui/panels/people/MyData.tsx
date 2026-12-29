"use client";

import * as React from "react";
import { deleteMe, exportMyProductData, previewMyProductMicroAppArchives, restoreMyProductMicroAppArchives, type ProductUserMicroAppArchivePreview, type ProductUserMicroAppArchiveSnapshot, type SessionCredentials } from "@/lib/api";
import { useProductAuth } from "@/lib/auth-provider";
import { Button, More, Note, Row, Rows, useFeedback } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { count } from "../work/format";
import { readMyFile, total } from "./data-logic";
import { Problem, errorText, statusOf, useAct } from "./parts";

const MAX = 10 * 1024 * 1024;

/** Your copy of your data, putting it back, and closing the account. These belong to the person, not to the Space. */
export function MyData({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { rootId, slug } = useShell();
  const { signOut, forgetSession } = useProductAuth();
  const { confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const [file, setFile] = React.useState<{ name: string; apps: ProductUserMicroAppArchiveSnapshot[]; ignored: number; preview: ProductUserMicroAppArchivePreview | null } | null>(null);
  const [result, setResult] = React.useState("");
  const input = React.useRef<HTMLInputElement>(null);

  const download = () => act("download", async () => {
    let data: Record<string, unknown>;
    try { data = await exportMyProductData(rootId, session); }
    catch (cause) { throw statusOf(cause) === 413 ? new Error("Your data is too big for one download. Nothing was saved. Write to us and we help.") : cause; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" })), link = document.createElement("a");
    link.href = url; link.download = `naelao-${slug}-my-data-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  const erase = () => confirm({ title: "Delete your account?", text: "This erases your sign-ins, saved chats and settings for good. Nobody can bring them back. Download your data first if you want a copy.", yes: "Delete my account", red: true, typeToConfirm: "DELETE", run: async () => {
    try { await deleteMe(rootId, session); } catch (cause) { throw new Error(errorText(cause, "Your account was not deleted. Try again.")); }
    // The account is gone, so a failed sign-out only has to be forgotten by this browser.
    await signOut().catch(forgetSession);
    window.location.assign("/");
  } });
  return (
    <div className="n-stack">
      <Rows label="Your data">
        <Row title="Download my data" sub="Your profile, chats, settings and app data in one file"><Button size="small" tone="line" busy={busy === "download"} onClick={() => void download()}>Download</Button></Row>
        <Row title="Delete my account" sub="For good, for every Space"><Button size="small" tone="red" onClick={erase}>Delete</Button></Row>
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
