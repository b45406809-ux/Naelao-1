"use client";

import { t as st } from "@/lib/i18n/screens/people";
import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { activateOpenRouterModel, deleteByokKey, getByokStatus, getOpenRouterModels, getShellManifest, selectByokKey, setByokKey, setUseOwnOpenRouterKey } from "@/lib/api";
import { offered } from "../bots/logic";
import { Button, Failed, Field, Input, Loading, Menu, More, Note, Pill, Row, Rows, SearchField, Switch, useFeedback, useLoad } from "../../kit";
import { names, shortDate } from "../work/format";
import { Problem, errorText, useAct, type Scope } from "./parts";
import { plainName } from "./words";

/** The Space's own OpenRouter keys. A key goes to the server once and never comes back. */
export function OwnKeys({ spaceId, session, edit }: Scope & { edit: boolean }) {
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(async () => {
    const [status, manifest] = await Promise.all([getByokStatus(spaceId, session), getShellManifest(spaceId, session)]);
    return { ...status, own: manifest.use_own_openrouter_key === true };
  }, [spaceId]);
  const [key, setKey] = React.useState(""), [name, setName] = React.useState("");
  if (failed) return <Failed onRetry={() => void reload()}>{st("people.keys.failed")}</Failed>;
  if (!data) return <Loading rows={2} />;
  const keys = data.providers.flatMap((item) => item.keys.map((entry) => ({ ...entry, provider: item.provider }))), has = keys.some((item) => item.provider === "openrouter");
  const use = (own: boolean) => {
    const run = () => act("own", async () => { await setUseOwnOpenRouterKey(spaceId, session, own); await reload(); }, own ? st("people.keys.usedNow") : st("people.keys.creditsNow"));
    if (own) confirm({ title: st("people.keys.payTitle"), text: st("people.keys.payText"), yes: st("people.keys.useMine"), run: async () => { await run(); } }); else void run();
  };
  const remove = (item: typeof keys[number]) => confirm({ title: st("people.keys.removeTitle"), text: st("people.keys.removeText"), yes: st("people.remove"), red: true, run: async () => { try { await deleteByokKey(spaceId, session, item.provider, item.id); } catch (cause) { throw new Error(errorText(cause)); } await reload(); say(t("t.keyRemoved")); } });
  return (
    <div className="n-stack">
      <Rows>
        <Row title={st("people.keys.useOwn")} sub={data.own ? st("people.keys.ownOn") : st("people.keys.ownOff")}>{edit ? <Switch label={st("people.keys.useOwn")} on={data.own} disabled={busy !== "" || ((!has || !data.planAllowed) && !data.own)} onChange={use} /> : <Pill>{data.own ? st("people.keys.on") : st("people.keys.off")}</Pill>}</Row>
        {keys.map((item) => <Row key={item.id} title={item.label || st("people.keys.unnamed")} sub={[item.provider === "openrouter" ? "OpenRouter" : plainName(item.provider), item.created_at ? st("people.keys.added", { date: shortDate(item.created_at) }) : ""].filter(Boolean).join(", ")}>{item.active ? <Pill tone="green">{st("people.keys.usedFirst")}</Pill> : null}
          {edit ? <Menu label={st("people.keys.moreFor", { name: item.label || st("people.keys.thisKey") })} items={[!item.active && item.provider === "openrouter" && { label: st("people.keys.useFirst"), icon: "star", onSelect: () => void act("pick", async () => { await selectByokKey(spaceId, session, item.provider, item.id); await reload(); }, st("people.keys.usedFirstNow")) }, { label: st("people.remove"), icon: "trash", bad: true, onSelect: () => remove(item) }]} /> : null}</Row>)}
      </Rows>
      <p className="n-grey n-small">{st("people.keys.providers")} <a href="https://openrouter.ai/docs/guides/overview/auth/byok" target="_blank" rel="noreferrer">{st("people.keys.providersLink")}</a></p>
      {data.planAllowed ? null : <Note>{st("people.keys.paidOnly")}</Note>}
      {data.own && !has ? <Note tone="warn">{st("people.keys.noKeyWarn")}</Note> : null}
      {!data.planAllowed ? null : edit ? <More title={has ? st("people.keys.addAnother") : st("people.keys.add")}><form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("add", async () => { await setByokKey(spaceId, session, "openrouter", key.trim(), name.trim()); setKey(""); setName(""); await reload(); }, st("people.keys.saved")); }}>
        <Field label={st("people.keys.field")} hint={st("people.keys.fieldHint")}><Input type="password" autoComplete="new-password" placeholder="sk-or-..." value={key} onChange={(event) => setKey(event.target.value)} /></Field>
        <Field label={st("people.keys.nameField")}><Input autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} /></Field>
        <div><Button type="submit" tone="dark" size="big" disabled={!key.trim()} busy={busy === "add"}>{st("people.keys.saveKey")}</Button></div></form></More> : <p className="n-grey">{st("people.keys.onlyAdmins")}</p>}
      <Problem>{error}</Problem>
      {has && data.planAllowed ? <KeyModels key={keys.map((item) => item.id).join()} spaceId={spaceId} session={session} edit={edit} /> : null}
    </div>
  );
}

/** Models the saved key may reach. The list alone doesn't prove it, so picking one sends a tiny test first. */
function KeyModels({ spaceId, session, edit }: Scope & { edit: boolean }) {
  const { say, confirm } = useFeedback();
  const [find, setFind] = React.useState("");
  const { data, error, reload } = useLoad(() => getOpenRouterModels(spaceId, session), [spaceId], { live: false });
  if (error) return <Failed onRetry={() => void reload()}>{st("people.keys.modelsFailed")}</Failed>;
  if (!data) return <Loading rows={1} />;
  const models = data.models.filter((item) => offered(item.model) && offered(item.id)), found = models.filter((item) => `${item.name} ${item.id}`.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 30);
  // An answering model must read text and long chats, and be able to use tools.
  const fits = (item: typeof models[number]) => (item.contextLength ?? 0) >= 200_000 && item.inputModalities?.includes("text") && item.outputModalities?.includes("text") && item.supportedParameters?.includes("tools");
  if (!models.length) return data.availability_note ? <Note>{data.availability_note}</Note> : null;
  return (
    <More title={st("people.keys.models")}><div className="n-stack">
      {(data.recommendations ?? []).map((item) => { const good = item.candidates.filter((one) => offered(one.model)); return good.length ? <p key={item.category} className="n-grey n-small"><strong>{item.label}:</strong> {names(good.map((one) => one.name))}</p> : null; })}
      <SearchField placeholder={st("people.keys.find")} value={find} onChange={setFind} />
      <Rows>{found.map((item) => <Row key={item.id} title={item.name} sub={item.contextLength ? st("people.keys.reads", { n: Math.round(item.contextLength * 0.75 / 1000).toLocaleString(dateLocale()) }) : null}>{data.active_model === item.model ? <Pill tone="green">{st("people.keys.inUse")}</Pill> : edit && fits(item) ? <Button size="small" tone="line" onClick={() => confirm({ title: st("people.keys.useTitle", { name: item.name }), text: st("people.keys.useText"), yes: st("people.keys.testAndUse"), run: async () => { try { await activateOpenRouterModel(spaceId, session, item.model); } catch (cause) { throw new Error(errorText(cause, st("people.keys.cantUse"))); } await reload(); say(t("t.inUse", { name: item.name })); } })}>{st("people.keys.use")}</Button> : null}</Row>)}</Rows>
      {found.length ? null : <p className="n-grey">{st("people.keys.noModel")}</p>}</div></More>
  );
}
