"use client";

// Things an owner can do by hand in the add-ons of this Space. Each one is shown back before it runs.

import { t } from "@/lib/i18n/screens/people";
import * as React from "react";
import { ApiError, callSpaceSharedExtensionBusinessAction, type SessionCredentials, type SpaceSharedExtensionApp } from "@/lib/api";
import { Button, Dialog, Failed, Field, Input, Loading, Note, Row, Rows, Switch, useLoad } from "../../kit";
import { buildBusinessActionPayload, initialValues, isKeyField, isUncertainBusinessActionFailure, parseBusinessActionList, withFreshKeys, type BusinessActionDefinition } from "./app-actions";
import { details } from "./requests";

type Scope = { spaceId: string; session: SessionCredentials };
type Entry = { appId: string; app: string; action: BusinessActionDefinition };
const label = (name: string) => details(JSON.stringify({ [name]: "" }))[0]!.label;
const Values = ({ value }: { value: unknown }) => <dl className="n-params">{details(JSON.stringify(value ?? {})).filter((line) => !isKeyField(line.key)).map((line) => <React.Fragment key={line.key}><dt>{line.label}</dt><dd style={{ whiteSpace: "pre-wrap" }}>{line.value}</dd></React.Fragment>)}</dl>;

function RunAction({ spaceId, session, entry: { appId, action }, onClose }: Scope & { entry: Entry; onClose: () => void }) {
  const [values, setValues] = React.useState(() => withFreshKeys(action.inputSchema, initialValues(action.inputSchema)));
  const [review, setReview] = React.useState<Record<string, unknown> | null>(null);
  const [state, setState] = React.useState<"" | "busy" | "unsure">("");
  const [error, setError] = React.useState("");
  const [result, setResult] = React.useState<unknown>(undefined);
  const reads = action.effects === "read_only", fields = Object.entries(action.inputSchema.properties).filter(([name]) => !isKeyField(name));
  const change = (name: string, value: string | boolean) => setValues((now) => withFreshKeys(action.inputSchema, { ...now, [name]: value }));
  const run = async (input: Record<string, unknown>) => {
    setState("busy"); setError("");
    try { setResult(await callSpaceSharedExtensionBusinessAction(spaceId, appId, session, { actionId: action.id, input })); setState(""); setReview(null); }
    catch (cause) {
      if (!reads && isUncertainBusinessActionFailure(cause)) { setState("unsure"); return; }
      setState(""); setReview(null);
      setError(cause instanceof ApiError && cause.status === 403 ? t("people.act.role") : cause instanceof ApiError && cause.status === 409 ? t("people.act.conflict") : t("people.act.refused"));
    }
  };
  return (
    <Dialog title={action.name} onClose={onClose}>
      <p className="n-lead">{action.description}</p>
      {result !== undefined ? <><Note tone="good">{t("people.act.done")}</Note><Values value={result} /><div className="n-dialog-end"><Button size="big" tone="dark" onClick={onClose}>{t("people.close")}</Button></div></>
        : review ? <><Values value={review} />
          {state === "unsure" ? <Note tone="warn">{t("people.act.noAnswer")}</Note> : <p className="n-grey">{reads ? t("people.act.reads") : t("people.act.changes")}</p>}
          <div className="n-dialog-end">{state === "unsure" ? null : <Button size="big" disabled={state === "busy"} onClick={() => setReview(null)}>{t("people.act.back")}</Button>}<Button size="big" tone="dark" busy={state === "busy"} onClick={() => void run(review)}>{state === "unsure" ? t("people.tryAgain") : reads ? t("people.act.showIt") : t("people.act.doIt")}</Button></div></>
          : <form className="n-stack" onSubmit={(event) => { event.preventDefault(); setError(""); try { setReview(buildBusinessActionPayload(action.inputSchema, values)); } catch { setError(t("people.act.checkValues")); } }}>
            {fields.map(([name, field]) => field.type === "array" ? <Note key={name}>{t("people.act.byBot", { name: label(name) })}</Note>
              : field.type === "boolean" ? <Row key={name} title={label(name)} sub={field.description}><Switch label={label(name)} on={values[name] === true} onChange={(on) => change(name, on)} /></Row>
                : <Field key={name} label={label(name)} hint={field.description}><Input required={action.inputSchema.required.includes(name)} value={String(values[name] ?? "")} onChange={(event) => change(name, event.target.value)}
                  {...(field.type === "integer" ? { type: "number", step: 1, min: field.minimum, max: field.maximum } : { minLength: field.minLength, maxLength: field.maxLength })} /></Field>)}
            {error ? <Note tone="bad">{error}</Note> : null}
            <div className="n-dialog-end"><Button size="big" onClick={onClose}>{t("people.cancel")}</Button><Button size="big" type="submit" tone="dark">{t("people.act.checkFirst")}</Button></div>
          </form>}
    </Dialog>
  );
}

export function AppActions({ apps, ...scope }: Scope & { apps: SpaceSharedExtensionApp[] }) {
  const [open, setOpen] = React.useState<Entry | null>(null);
  const { data, error, reload } = useLoad(async (): Promise<Entry[]> => {
    const wanted = new Map(apps.flatMap((app) => (app.business_action_apps ?? []).map((id) => [id, app.name] as const)));
    const lists = await Promise.all([...wanted].map(async ([appId, app]) => parseBusinessActionList(await callSpaceSharedExtensionBusinessAction(scope.spaceId, appId, scope.session, {})).map((action) => ({ appId, app, action }))));
    return lists.flat();
  }, [scope.spaceId, apps]);
  if (error) return <Failed onRetry={() => void reload()}>{t("people.act.loadFailed")}</Failed>;
  if (!data) return <Loading />;
  return <>{data.length ? <Rows>{data.map((entry) => <Row key={`${entry.appId}:${entry.action.id}`} title={entry.action.name} sub={`${entry.app} · ${entry.action.description}`}><Button tone="line" onClick={() => setOpen(entry)}>{t("people.open")}</Button></Row>)}</Rows> : <p className="n-grey">{t("people.act.nothing")}</p>}
    {open ? <RunAction {...scope} entry={open} onClose={() => setOpen(null)} /> : null}</>;
}
