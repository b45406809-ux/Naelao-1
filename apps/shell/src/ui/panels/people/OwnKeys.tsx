"use client";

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
    const [providers, manifest] = await Promise.all([getByokStatus(spaceId, session), getShellManifest(spaceId, session)]);
    return { providers, own: manifest.use_own_openrouter_key === true };
  }, [spaceId]);
  const [key, setKey] = React.useState(""), [name, setName] = React.useState("");
  if (failed) return <Failed onRetry={() => void reload()}>Your keys did not load.</Failed>;
  if (!data) return <Loading rows={2} />;
  const keys = data.providers.flatMap((item) => item.keys.map((entry) => ({ ...entry, provider: item.provider }))), has = keys.some((item) => item.provider === "openrouter");
  const use = (own: boolean) => {
    const run = () => act("own", async () => { await setUseOwnOpenRouterKey(spaceId, session, own); await reload(); }, own ? "Your key is used now" : "Your plan's credits are used now");
    if (own) confirm({ title: "Pay OpenRouter yourself?", text: "Answers in this Space then use your key, and OpenRouter bills you for them. They no longer use your plan's credits.", yes: "Use my key", run: async () => { await run(); } }); else void run();
  };
  const remove = (item: typeof keys[number]) => confirm({ title: "Remove this key?", text: "Naelao forgets it. To use it again you paste it again.", yes: "Remove", red: true, run: async () => { try { await deleteByokKey(spaceId, session, item.provider, item.id); } catch (cause) { throw new Error(errorText(cause)); } await reload(); say(t("t.keyRemoved")); } });
  return (
    <div className="n-stack">
      <Rows>
        <Row title="Use my own OpenRouter key" sub={data.own ? "OpenRouter bills you for the answers" : "Off. Your plan's credits pay for the answers."}>{edit ? <Switch label="Use my own OpenRouter key" on={data.own} disabled={busy !== "" || (!has && !data.own)} onChange={use} /> : <Pill>{data.own ? "On" : "Off"}</Pill>}</Row>
        {keys.map((item) => <Row key={item.id} title={item.label || "Key without a name"} sub={[item.provider === "openrouter" ? "OpenRouter" : plainName(item.provider), item.created_at ? `added ${shortDate(item.created_at)}` : ""].filter(Boolean).join(", ")}>{item.active ? <Pill tone="green">Used first</Pill> : null}
          {edit ? <Menu label={`More for ${item.label || "this key"}`} items={[!item.active && item.provider === "openrouter" && { label: "Use this first", icon: "star", onSelect: () => void act("pick", async () => { await selectByokKey(spaceId, session, item.provider, item.id); await reload(); }, "Used first now") }, { label: "Remove", icon: "trash", bad: true, onSelect: () => remove(item) }]} /> : null}</Row>)}
      </Rows>
      {data.own && !has ? <Note tone="warn">Bots can&apos;t answer until you add a key, or turn this off.</Note> : null}
      {edit ? <More title={has ? "Add another key" : "Add a key"}><form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("add", async () => { await setByokKey(spaceId, session, "openrouter", key.trim(), name.trim()); setKey(""); setName(""); await reload(); }, "Key saved and used first"); }}>
        <Field label="OpenRouter key" hint="It is locked away and never shown again. If it fails, the next key is tried."><Input type="password" autoComplete="new-password" placeholder="sk-or-..." value={key} onChange={(event) => setKey(event.target.value)} /></Field>
        <Field label="Name, if you like"><Input autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} /></Field>
        <div><Button type="submit" tone="dark" size="big" disabled={!key.trim()} busy={busy === "add"}>Save key</Button></div></form></More> : <p className="n-grey">Only owners and admins can change keys.</p>}
      <Problem>{error}</Problem>
      {has ? <KeyModels key={keys.map((item) => item.id).join()} spaceId={spaceId} session={session} edit={edit} /> : null}
    </div>
  );
}

/** Models the saved key may reach. The list alone doesn't prove it, so picking one sends a tiny test first. */
function KeyModels({ spaceId, session, edit }: Scope & { edit: boolean }) {
  const { say, confirm } = useFeedback();
  const [find, setFind] = React.useState("");
  const { data, error, reload } = useLoad(() => getOpenRouterModels(spaceId, session), [spaceId]);
  if (error) return <Failed onRetry={() => void reload()}>The models of your key did not load. The key itself is safe.</Failed>;
  if (!data) return <Loading rows={1} />;
  const models = data.models.filter((item) => offered(item.model) && offered(item.id)), found = models.filter((item) => `${item.name} ${item.id}`.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 30);
  // An answering model must read text and long chats, and be able to use tools.
  const fits = (item: typeof models[number]) => (item.contextLength ?? 0) >= 200_000 && item.inputModalities?.includes("text") && item.outputModalities?.includes("text") && item.supportedParameters?.includes("tools");
  if (!models.length) return data.availability_note ? <Note>{data.availability_note}</Note> : null;
  return (
    <More title="Models for your key"><div className="n-stack">
      {(data.recommendations ?? []).map((item) => { const good = item.candidates.filter((one) => offered(one.model)); return good.length ? <p key={item.category} className="n-grey n-small"><strong>{item.label}:</strong> {names(good.map((one) => one.name))}</p> : null; })}
      <SearchField placeholder="Find a model" value={find} onChange={setFind} />
      <Rows>{found.map((item) => <Row key={item.id} title={item.name} sub={item.contextLength ? `Reads about ${Math.round(item.contextLength * 0.75 / 1000).toLocaleString(dateLocale())} thousand words at once` : null}>{data.active_model === item.model ? <Pill tone="green">In use</Pill> : edit && fits(item) ? <Button size="small" tone="line" onClick={() => confirm({ title: `Use ${item.name}?`, text: "Naelao first sends one tiny test with your key. OpenRouter may charge you a fraction of a cent for it. Then every bot without its own model uses this one.", yes: "Test and use", run: async () => { try { await activateOpenRouterModel(spaceId, session, item.model); } catch (cause) { throw new Error(errorText(cause, "Your key can't use this model. Pick another one.")); } await reload(); say(t("t.inUse", { name: item.name })); } })}>Use</Button> : null}</Row>)}</Rows>
      {found.length ? null : <p className="n-grey">No model with that name.</p>}</div></More>
  );
}
