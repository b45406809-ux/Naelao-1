"use client";

// Templates already used in a Space: updates to their questions, letting go of them, and removing the bots they made.

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import {
  applySpaceTemplateInstallationLifecycle, applySpaceTemplateSetupUpdate, archiveAndCleanupProjectWorkspace, getProjectWorkspaceCleanupStatus, listSpaceTemplateInstallations, previewSpaceTemplateInstallationLifecycle, previewSpaceTemplateSetupUpdate,
  type SpaceTemplateInstallationRecord, type SpaceTemplateSetupMigrationPreview, type SpaceTemplateSetupValues,
} from "@/lib/api";
import { safeTemplateProjectIds } from "@/lib/template-installation-review";
import { Button, Dialog, Failed, Loading, Menu, More, Note, Row, Rows, Switch, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { count, shortDate } from "../work/format";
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
  if (list.error) return <Failed onRetry={() => void list.reload()}>The templates did not load.</Failed>;
  if (!list.data) return <Loading rows={1} />;
  const { installations, cleaned } = list.data;
  if (!installations.length) return <p className="n-grey">No template was used here.</p>;
  const source = (record: SpaceTemplateInstallationRecord) => ({ source_listing_id: record.source_update!.source_listing_id!, source_artifact_sha256: record.source_update!.source_artifact_sha256!, expected_artifact_sha256: record.artifact_sha256, expected_setup_revision: record.setup_revision });
  const link = (record: SpaceTemplateInstallationRecord, operation: "detach" | "reattach") => act(record.blueprint_id, async () => {
    const preview = await previewSpaceTemplateInstallationLifecycle(spaceId, record.blueprint_id, session, operation);
    confirm({ title: operation === "detach" ? `Let go of ${plainName(record.blueprint_id)}?` : `Follow ${plainName(record.blueprint_id)} again?`, yes: operation === "detach" ? "Let go" : "Follow again",
      text: operation === "detach" ? `The template stops managing its answers here${preview.effects.pending_setup_draft === "deleted" ? ", and unfinished answers are deleted" : ""}. Its bots and add-ons stay. Anything you pay elsewhere goes on until you cancel it there.` : "You can change its answers here again. Nothing is added a second time.",
      run: async () => { try { await applySpaceTemplateInstallationLifecycle(spaceId, session, preview); } catch (cause) { throw new Error(errorText(cause)); } finally { await list.reload(); } say(operation === "detach" ? t("t.letGo") : t("t.followingAgain")); } });
  });
  const removeBot = (id: string, name: string) => confirm({ title: `Remove ${name} and its files?`, text: "The bot is put away and its files are erased. This can't be undone. Add-ons, connected accounts and anything you pay elsewhere stay as they are.", yes: "Remove", red: true, run: async () => {
    let cursor: string | undefined, left = 0;
    try { for (let page = 0; page < 50; page++) { const next = await archiveAndCleanupProjectWorkspace(spaceId, id, session, cursor); left = (next.providerDeletion?.pending ?? 0) + (next.providerDeletion?.unresolved ?? 0); if (!next.hasMore) break; cursor = next.nextCursor; } }
    catch (cause) { throw new Error(errorText(cause, "It was not finished. Try again, it goes on where it stopped.")); } finally { await list.reload(); }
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
            <Row title={name} sub={[record.status === "failed" ? "It was not set up completely" : record.status === "installing" ? "Being set up" : away ? "You let go of it" : `Used since ${shortDate(record.created_at)}`, news?.status === "update_available" ? "A newer version is out" : news?.status === "source_unavailable" ? "Its maker no longer offers it" : ""].filter(Boolean).join(". ")}>
              {news?.setup_migration_available && news.source_listing_id && news.source_artifact_sha256 && !away ? <Button size="small" tone="line" busy={busy === `u${record.blueprint_id}`} onClick={() => void act(`u${record.blueprint_id}`, async () => setUpdate({ record, preview: await previewSpaceTemplateSetupUpdate(spaceId, record.blueprint_id, session, source(record)) }))}>Update answers</Button> : null}
              {record.status === "installed" ? <Menu label={`More for ${name}`} items={[{ label: away ? "Follow it again" : "Let go of it", icon: "link", onSelect: () => void link(record, away ? "reattach" : "detach") }]} /> : null}</Row>
            {news?.status === "update_available" && (extra || news.terms_changed) ? <p className="n-grey n-small">{[extra ? `The new version changes ${count(extra, "add-on")}` : "", news.terms_changed ? "Its terms changed too" : ""].filter(Boolean).join(". ")}.</p> : null}
            {made.length ? <More title={count(made.length, "bot it made", "bots it made")}><Rows>{made.map((id) => {
              const bot = botById(id), state = cleaned.find((item) => item.projectId === id)?.status, title = bot?.name ?? "A bot you removed";
              return <Row key={id} title={title} sub={state === "complete" ? "Removed, files erased" : state === "cleaning" || state === "pending" ? "Being removed" : null} onOpen={bot ? () => go(`bots/${id}`) : undefined}>{state === "complete" ? null : <Button size="small" onClick={() => removeBot(id, title)}>{state ? "Go on removing" : "Remove"}</Button>}</Row>;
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
    <Dialog title="Update the template's answers" onClose={onClose} wide>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("apply", () => onApply(values, cleared, dropped.length > 0 && lose)); }}>
        <p className="n-lead">This changes the answers only. Your bots and add-ons stay as they are.</p>
        <TemplateFields groups={preview.setup_schema_groups} values={values} onChange={(next, project_id, field_id) => { setValues(next); setCleared((now) => { const rest = now.filter((item) => item.project_id !== project_id || item.field_id !== field_id); return next[project_id]?.[field_id] === undefined ? [...rest, { project_id, field_id }] : rest; }); }} />
        {dropped.length ? <Note tone="warn"><span className="n-line" style={{ flexWrap: "nowrap" }}><span style={{ flex: 1 }}>These saved answers are deleted: {dropped.join(", ")}.</span><Switch label="Yes, delete these answers" on={lose} onChange={setLose} /></span></Note> : null}
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button type="submit" size="big" tone="dark" busy={busy === "apply"} disabled={missing(preview.setup_schema_groups, values).length > 0 || (dropped.length > 0 && !lose)}>Update</Button></div>
      </form>
    </Dialog>
  );
}
