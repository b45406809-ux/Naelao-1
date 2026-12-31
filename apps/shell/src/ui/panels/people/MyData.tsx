"use client";

import { t } from "@/lib/i18n/screens/people";
import * as React from "react";
import { exportMyProductData, previewMyProductMicroAppArchives, restoreMyProductMicroAppArchives, type ProductUserMicroAppArchivePreview, type ProductUserMicroAppArchiveSnapshot, type SessionCredentials } from "@/lib/api";
import { cancelAccountDeletion, downloadDataExport, getAccountDeletion, listDataExports, requestAccountDeletion, startDataExport, type DataExport } from "@/lib/api/data-export";
import { Button, More, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { dateLocale } from "@/lib/i18n/translator";
import { readMyFile, total } from "./data-logic";
import { Problem, errorText, statusOf, useAct } from "./parts";

const MAX = 10 * 1024 * 1024;
const day = (value: string) => new Date(value).toLocaleDateString(dateLocale(), { day: "numeric", month: "long", year: "numeric" });
const STATE = { queued: "people.data.queued", running: "people.data.queued", ready: "people.ready", failed: "people.data.failed", expired: "people.data.expired" } as const satisfies Record<DataExport["status"], string>;
const entries = (n: number) => t("people.data.entries", { count: n, n: n.toLocaleString(dateLocale()) });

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
  }, t("people.data.making"));
  const fetchZip = (item: DataExport) => act(item.id, async () =>
    save(await downloadDataExport(rootId, session, item.id), `naelao-export-${item.created_at.slice(0, 10)}.zip`));
  const download = () => act("download", async () => {
    let data: Record<string, unknown>;
    try { data = await exportMyProductData(rootId, session); }
    catch (cause) { throw statusOf(cause) === 413 ? new Error(t("people.data.tooBig")) : cause; }
    save(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }), `naelao-${slug}-my-data-${new Date().toISOString().slice(0, 10)}.json`);
  }, t("people.data.downloaded"));
  const open = (picked: File | undefined) => {
    setFile(null); setResult("");
    if (picked) void act("open", async () => {
      if (picked.size > MAX) throw new Error(t("people.data.over10"));
      const found = readMyFile(await picked.text(), session.endUserId, spaceId);
      setFile({ name: picked.name, ...found, preview: found.apps.length ? await previewMyProductMicroAppArchives(spaceId, session, found.apps) : null });
    });
  };
  const adds = file?.preview?.results.reduce((sum, item) => sum + item.would_insert_rows, 0) ?? 0, keeps = file?.preview?.results.reduce((sum, item) => sum + item.would_preserve_rows, 0) ?? 0;
  const restore = () => file?.preview && act("restore", async () => {
    const { results } = await restoreMyProductMicroAppArchives(spaceId, session, file.preview!.preview_id, file.apps);
    setResult(t("people.data.restored", { entries: entries(total(Object.fromEntries(results.map((item, index) => [index, item.inserted_rows])))) }));
    setFile(null);
  });
  const erase = () => confirm({ title: t("people.data.deleteTitle"), text: t("people.data.deleteText"), yes: t("people.data.deleteYes"), red: true, typeToConfirm: "DELETE", run: async () => {
    try { deletion.setData(await requestAccountDeletion(rootId, session)); } catch (cause) { throw new Error(errorText(cause, t("people.data.notScheduled"))); }
  } });
  const keep = () => act("keep", async () => { await cancelAccountDeletion(rootId, session); await deletion.reload(); }, t("people.data.stays"));
  const leaving = deletion.data?.status === "scheduled" || deletion.data?.status === "running";
  const admin = space?.role === "admin" || space?.role === "owner";
  return (
    <div className="n-stack">
      {leaving ? <Note tone="bad">{deletion.data?.status === "running" ? t("people.data.deletingNow") : t("people.data.willDelete", { date: day(deletion.data!.execute_after!) })}</Note> : null}
      <Rows label={t("people.data.yourData")}>
        <Row title={t("people.data.exportMine")} sub={t("people.data.exportMineSub")}><Button size="small" tone="line" busy={busy === "user"} onClick={() => void make("user")}>{t("people.data.export")}</Button></Row>
        {admin && spaceId ? <Row title={t("people.data.exportSpace")} sub={t("people.data.exportSpaceSub")}><Button size="small" tone="line" busy={busy === "space"} onClick={() => void make("space")}>{t("people.data.export")}</Button></Row> : null}
        {list.filter((item) => item.status !== "expired").map((item) => <Row key={item.id} title={t(item.scope === "space" ? "people.data.spaceItem" : "people.data.mineItem", { date: day(item.created_at) })}
          sub={item.status === "ready" && item.expires_at ? t("people.data.readyUntil", { date: day(item.expires_at) }) : t(STATE[item.status])}>
          {item.status === "ready" ? <Button size="small" tone="dark" busy={busy === item.id} onClick={() => void fetchZip(item)}>{t("people.download")}</Button> : null}
        </Row>)}
        <Row title={t("people.data.appData")} sub={t("people.data.appDataSub")}><Button size="small" tone="line" busy={busy === "download"} onClick={() => void download()}>{t("people.download")}</Button></Row>
        {leaving
          ? <Row title={t("people.data.keepTitle")} sub={t("people.data.keepSub")}>{deletion.data?.status === "scheduled" ? <Button size="small" tone="dark" busy={busy === "keep"} onClick={() => void keep()}>{t("people.data.keepIt")}</Button> : null}</Row>
          : <Row title={t("people.data.deleteYes")} sub={t("people.data.deleteSub")}><Button size="small" tone="red" onClick={erase}>{t("people.data.delete")}</Button></Row>}
      </Rows>
      <Problem>{error}</Problem>
      {result ? <Note tone="good">{result}</Note> : null}
      {spaceId ? <More title={t("people.data.putBackTitle")} open={Boolean(file)}><div className="n-stack">
        <p className="n-grey">{t("people.data.putBackText")}</p>
        <input ref={input} type="file" accept="application/json,.json" hidden onChange={(event) => { open(event.target.files?.[0]); event.target.value = ""; }} />
        {file ? <><p>{file.preview ? t("people.data.toAdd", { name: file.name, entries: entries(adds), kept: keeps.toLocaleString(dateLocale()) }) : t("people.data.noAppData", { name: file.name })}{file.ignored ? ` ${t("people.data.ignored", { count: file.ignored, n: file.ignored.toLocaleString(dateLocale()) })}` : ""}</p>
          <div className="n-line">{adds ? <Button tone="dark" size="small" busy={busy === "restore"} onClick={() => void restore()}>{t("people.data.putItBack")}</Button> : null}<Button size="small" onClick={() => setFile(null)}>{t("people.cancel")}</Button></div></>
          : <div><Button size="small" tone="line" icon="upload" busy={busy === "open"} onClick={() => input.current?.click()}>{t("people.data.pickFile")}</Button></div>}
      </div></More> : null}
    </div>
  );
}
