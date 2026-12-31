"use client";

// Templates already used in a Space: updates to their questions, letting go of them, and removing the bots they made.

import { t as st } from "@/lib/i18n/screens/people";
import { dateLocale, t } from "@/lib/i18n/translator";
import * as React from "react";
import {
  applySpaceTemplateInstallationLifecycle, applySpaceTemplateSetupUpdate, archiveAndCleanupProjectWorkspace, getProjectWorkspaceCleanupStatus, listSpaceTemplateInstallations, previewSpaceTemplateInstallationLifecycle, previewSpaceTemplateSetupUpdate,
  type SpaceTemplateInstallationRecord, type SpaceTemplateSetupMigrationPreview, type SpaceTemplateSetupValues,
} from "@/lib/api";
import { safeTemplateProjectIds } from "@/lib/template-installation-review";
import { Button, Dialog, Failed, Loading, Menu, More, Note, Row, Rows, Switch, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { shortDate } from "../work/format";
import { TemplateFields } from "./TemplateFields";
import { Problem, errorText, useAct, type Scope } from "./parts";
import { missing } from "./template-logic";
import { plainName } from "./words";

export function TemplateStatus({ spaceId, session }: Scope) {
  const { botById, go } = useShell();
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const list = useLoad(async () => {
    const { installations } = await listSpaceTemplateInstallations(spaceId, session), ids = [...new Set(installations.flatMap((item) => safeTemplateProjectIds(item.project_ids)))];
    const cleaned = ids.length ? await getProjectWorkspaceCleanupStatus(spaceId, ids.slice(0, 256), session).then((next) => next.items).catch(() => []) : [];
    return { installations, cleaned };
  }, [spaceId]);
  const [update, setUpdate] = React.useState<{ record: SpaceTemplateInstallationRecord; preview: SpaceTemplateSetupMigrationPreview } | null>(null);
  if (list.error) return <Failed onRetry={() => void list.reload()}>{st("people.tpl.failed")}</Failed>;
  if (!list.data) return <Loading rows={1} />;
  const { installations, cleaned } = list.data;
  if (!installations.length) return <p className="n-grey">{st("people.tpl.noneUsed")}</p>;
  const source = (record: SpaceTemplateInstallationRecord) => ({ source_listing_id: record.source_update!.source_listing_id!, source_artifact_sha256: record.source_update!.source_artifact_sha256!, expected_artifact_sha256: record.artifact_sha256, expected_setup_revision: record.setup_revision });
  const link = (record: SpaceTemplateInstallationRecord, operation: "detach" | "reattach") => act(record.blueprint_id, async () => {
    const preview = await previewSpaceTemplateInstallationLifecycle(spaceId, record.blueprint_id, session, operation);
    confirm({ title: st(operation === "detach" ? "people.tpl.letGoTitle" : "people.tpl.followTitle", { name: plainName(record.blueprint_id) }), yes: st(operation === "detach" ? "people.tpl.letGo" : "people.tpl.followAgain"),
      text: st(operation !== "detach" ? "people.tpl.followText" : preview.effects.pending_setup_draft === "deleted" ? "people.tpl.letGoTextDraft" : "people.tpl.letGoText"),
      run: async () => { try { await applySpaceTemplateInstallationLifecycle(spaceId, session, preview); } catch (cause) { throw new Error(errorText(cause)); } finally { await list.reload(); } say(operation === "detach" ? t("t.letGo") : t("t.followingAgain")); } });
  });
  const removeBot = (id: string, name: string) => confirm({ title: st("people.tpl.removeTitle", { name }), text: st("people.tpl.removeText"), yes: st("people.remove"), red: true, run: async () => {
    let cursor: string | undefined, left = 0;
    try { for (let page = 0; page < 50; page++) { const next = await archiveAndCleanupProjectWorkspace(spaceId, id, session, cursor); left = (next.providerDeletion?.pending ?? 0) + (next.providerDeletion?.unresolved ?? 0); if (!next.hasMore) break; cursor = next.nextCursor; } }
    catch (cause) { throw new Error(errorText(cause, st("people.tpl.notFinished"))); } finally { await list.reload(); }
    say(left ? t("t.removedCleanup", { name, count: left }) : t("t.isRemoved", { name }));
  } });
  return (
    <div className="n-stack">
      <Problem>{error}</Problem>
      {installations.map((record) => {
        const name = plainName(record.blueprint_id), away = record.lifecycle_state === "detached", news = record.source_update, made = safeTemplateProjectIds(record.project_ids);
        const extra = news ? news.added_required_extensions.length + news.removed_required_extensions.length + news.changed_required_extension_versions.length : 0;
        return (
          <div key={record.blueprint_id}>
            <Row title={name} sub={[record.status === "failed" ? st("people.tpl.installFailed") : record.status === "installing" ? st("people.tpl.installing") : away ? st("people.tpl.letGoState") : st("people.tpl.usedSince", { date: shortDate(record.created_at) }), news?.status === "update_available" ? st("people.tpl.newer") : news?.status === "source_unavailable" ? st("people.tpl.gone") : ""].filter(Boolean).join(". ")}>
              {news?.setup_migration_available && news.source_listing_id && news.source_artifact_sha256 && !away ? <Button size="small" tone="line" busy={busy === `u${record.blueprint_id}`} onClick={() => void act(`u${record.blueprint_id}`, async () => setUpdate({ record, preview: await previewSpaceTemplateSetupUpdate(spaceId, record.blueprint_id, session, source(record)) }))}>{st("people.tpl.updateAnswers")}</Button> : null}
              {record.status === "installed" ? <Menu label={st("people.tpl.moreFor", { name })} items={[{ label: away ? st("people.tpl.followIt") : st("people.tpl.letGoOfIt"), icon: "link", onSelect: () => void link(record, away ? "reattach" : "detach") }]} /> : null}</Row>
            {news?.status === "update_available" && (extra || news.terms_changed) ? <p className="n-grey n-small">{[extra ? st("people.tpl.addons", { count: extra, n: extra.toLocaleString(dateLocale()) }) : "", news.terms_changed ? st("people.tpl.terms") : ""].filter(Boolean).join(" ")}</p> : null}
            {made.length ? <More title={st("people.tpl.madeBots", { count: made.length, n: made.length.toLocaleString(dateLocale()) })}><Rows>{made.map((id) => {
              const bot = botById(id), state = cleaned.find((item) => item.projectId === id)?.status, title = bot?.name ?? st("people.tpl.removedBot");
              return <Row key={id} title={title} sub={state === "complete" ? st("people.tpl.erased") : state === "cleaning" || state === "pending" ? st("people.tpl.removing") : null} onOpen={bot ? () => go(`bots/${id}`) : undefined}>{state === "complete" ? null : <Button size="small" onClick={() => removeBot(id, title)}>{state ? st("people.tpl.goOnRemoving") : st("people.remove")}</Button>}</Row>;
            })}</Rows></More> : null}
          </div>);
      })}
      {update ? <UpdateDialog preview={update.preview} onClose={() => setUpdate(null)} onApply={async (values, cleared, lose) => { await applySpaceTemplateSetupUpdate(spaceId, update.record.blueprint_id, session, { ...source(update.record), setup_values: values, clear_fields: cleared, confirm_data_loss: lose }); setUpdate(null); await list.reload(); say(t("t.answersUpdated")); }} /> : null}
    </div>
  );
}

function UpdateDialog({ preview, onClose, onApply }: { preview: SpaceTemplateSetupMigrationPreview; onClose: () => void; onApply: (values: SpaceTemplateSetupValues, cleared: Array<{ project_id: string; field_id: string }>, lose: boolean) => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [values, setValues] = React.useState(preview.values), [cleared, setCleared] = React.useState<Array<{ project_id: string; field_id: string }>>([]), [lose, setLose] = React.useState(false);
  const dropped = preview.setup_migration_operations.flatMap((step) => step.kind === "drop" ? [plainName(step.fieldId)] : []);
  return (
    <Dialog title={st("people.tpl.updateTitle")} onClose={onClose} wide>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("apply", () => onApply(values, cleared, dropped.length > 0 && lose)); }}>
        <p className="n-lead">{st("people.tpl.updateText")}</p>
        <TemplateFields groups={preview.setup_schema_groups} values={values} onChange={(next, project_id, field_id) => { setValues(next); setCleared((now) => { const rest = now.filter((item) => item.project_id !== project_id || item.field_id !== field_id); return next[project_id]?.[field_id] === undefined ? [...rest, { project_id, field_id }] : rest; }); }} />
        {dropped.length ? <Note tone="warn"><span className="n-line" style={{ flexWrap: "nowrap" }}><span style={{ flex: 1 }}>{st("people.tpl.dropped", { list: dropped.join(", ") })}</span><Switch label={st("people.tpl.yesDelete")} on={lose} onChange={setLose} /></span></Note> : null}
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("people.notNow")}</Button><Button type="submit" size="big" tone="dark" busy={busy === "apply"} disabled={missing(preview.setup_schema_groups, values).length > 0 || (dropped.length > 0 && !lose)}>{st("people.tpl.update")}</Button></div>
      </form>
    </Dialog>
  );
}
