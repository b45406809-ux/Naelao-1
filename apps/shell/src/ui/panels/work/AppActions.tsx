"use client";

// Things an owner can do by hand in the add-ons of this Space. Each one is shown back before it runs.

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
      setError(cause instanceof ApiError && cause.status === 403 ? "Your role can't do this." : cause instanceof ApiError && cause.status === 409 ? "Something changed in the meantime. Check the values and try again." : "The add-on turned this down. Check the values and try again.");
    }
  };
  return (
    <Dialog title={action.name} onClose={onClose}>
      <p className="n-lead">{action.description}</p>
      {result !== undefined ? <><Note tone="good">Done.</Note><Values value={result} /><div className="n-dialog-end"><Button size="big" tone="dark" onClick={onClose}>Close</Button></div></>
        : review ? <><Values value={review} />
          {state === "unsure" ? <Note tone="warn">No answer came back, so it may already be done. Trying again is safe: it won&apos;t happen twice.</Note> : <p className="n-grey">{reads ? "This only reads. Nothing changes." : "This changes your data in the add-on."}</p>}
          <div className="n-dialog-end">{state === "unsure" ? null : <Button size="big" disabled={state === "busy"} onClick={() => setReview(null)}>Back</Button>}<Button size="big" tone="dark" busy={state === "busy"} onClick={() => void run(review)}>{state === "unsure" ? "Try again" : reads ? "Show it" : "Do it"}</Button></div></>
          : <form className="n-stack" onSubmit={(event) => { event.preventDefault(); setError(""); try { setReview(buildBusinessActionPayload(action.inputSchema, values)); } catch { setError("Check the values: something is missing or out of range."); } }}>
            {fields.map(([name, field]) => field.type === "array" ? <Note key={name}>{label(name)} can only be filled in by a bot. Ask one to do this.</Note>
              : field.type === "boolean" ? <Row key={name} title={label(name)} sub={field.description}><Switch label={label(name)} on={values[name] === true} onChange={(on) => change(name, on)} /></Row>
                : <Field key={name} label={label(name)} hint={field.description}><Input required={action.inputSchema.required.includes(name)} value={String(values[name] ?? "")} onChange={(event) => change(name, event.target.value)}
                  {...(field.type === "integer" ? { type: "number", step: 1, min: field.minimum, max: field.maximum } : { minLength: field.minLength, maxLength: field.maxLength })} /></Field>)}
            {error ? <Note tone="bad">{error}</Note> : null}
            <div className="n-dialog-end"><Button size="big" onClick={onClose}>Cancel</Button><Button size="big" type="submit" tone="dark">Check it first</Button></div>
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
  if (error) return <Failed onRetry={() => void reload()}>The add-on actions did not load.</Failed>;
  if (!data) return <Loading />;
  return <>{data.length ? <Rows>{data.map((entry) => <Row key={`${entry.appId}:${entry.action.id}`} title={entry.action.name} sub={`${entry.app} · ${entry.action.description}`}><Button tone="line" onClick={() => setOpen(entry)}>Open</Button></Row>)}</Rows> : <p className="n-grey">Nothing here for your role.</p>}
    {open ? <RunAction {...scope} entry={open} onClose={() => setOpen(null)} /> : null}</>;
}
