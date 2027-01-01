"use client";

import * as React from "react";
import { listPublicForms, publishPublicForm, removePublicForm, type PublicForm } from "@/lib/api";
import { Button, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { t as st } from "@/lib/i18n/screens/content";

/** The public forms an add-on declares. Nothing is public until someone here has seen what it asks and published it. */
export function PublicForms({ spaceId, session, botId, installId }: Scope & { botId: string; installId: string }) {
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  // A host without public forms answers "not found": there is nothing to show then.
  const { data, reload } = useLoad(() => listPublicForms(spaceId, botId, installId, session).catch(() => ({ forms: [] as PublicForm[], ready: false })), [spaceId, session, botId, installId]);
  if (!data?.forms.length) return null;
  const publish = (form: PublicForm) => confirm({ title: st("content.forms.publishTitle", { name: form.title }), text: st("content.forms.publishText", { list: asks(form) }), yes: st("content.forms.publish"), run: async () => {
    await publishPublicForm(spaceId, botId, installId, form, session); await reload(); say(st("content.forms.published", { name: form.title }));
  } });
  return <Rows label={st("content.forms.title")}>
    {data.forms.map((form) => <React.Fragment key={`${form.gadget_id}.${form.form_id}`}>
      <Row title={form.title} sub={st("content.forms.asks", { list: asks(form) })}>
        {(!form.url || form.changed) && <Button size="small" tone="line" disabled={!data.ready} onClick={() => publish(form)}>{st("content.forms.publish")}</Button>}
        {form.url && <Button size="small" tone="line" busy={busy === form.form_id} disabled={Boolean(busy)} onClick={() => void act(form.form_id, async () => {
          await removePublicForm(spaceId, botId, installId, form, session); await reload(); say(st("content.forms.takenDown", { name: form.title }));
        })}>{st("content.forms.takeDown")}</Button>}
      </Row>
      {form.url && (form.changed ? <Note tone="warn">{st("content.forms.changed")}</Note> : <span className="n-line">
        <a className="n-small" style={{ overflowWrap: "anywhere", minWidth: 0 }} href={form.url} target="_blank" rel="noreferrer">{form.url}</a>
        <Button size="small" tone="line" onClick={() => void navigator.clipboard.writeText(form.url!).then(() => say(st("content.forms.copied")))}>{st("content.forms.copy")}</Button>
      </span>)}
    </React.Fragment>)}
    {!data.ready && <Note>{st("content.forms.notReady")}</Note>}
    {error && <Note tone="bad">{error}</Note>}
  </Rows>;
}

const asks = (form: PublicForm) => form.fields.map((field) => field.label).join(", ");
