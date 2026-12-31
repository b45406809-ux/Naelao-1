"use client";

// The Space's own rules: what runs without asking, what always asks, and how much is left to the bots.

import { t as st } from "@/lib/i18n/screens/people";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getAssistantCapabilities, getAssistantPolicy, updateAssistantPolicy, type AssistantPolicy, type SessionCredentials } from "@/lib/api";
import { canManageSpaceSettings } from "@/lib/roles";
import { Button, Dialog, Failed, IconButton, Input, Loading, Row, Rows, SearchField, Segment, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { useSession } from "../../shell/SessionContext";
import { useShell } from "../../shell/ShellData";
import { dateLocale } from "@/lib/i18n/translator";
import { Blank, refused } from "./parts";
import { actionSource, actionTitle } from "./requests";

type Scope = { spaceId: string; session: SessionCredentials };
type List = "auto_approved_actions" | "ask_before_actions";
export const COMMANDS = "Bash";

export function usePolicy({ spaceId, session }: Scope) {
  const { space } = useShell();
  const { say } = useFeedback();
  const policy = useLoad(() => getAssistantPolicy(spaceId, session), [spaceId]);
  const [busy, setBusy] = React.useState(false);
  const { setData } = policy;
  const save = React.useCallback(async (patch: Partial<AssistantPolicy>, done: string, back?: Partial<AssistantPolicy>) => {
    setBusy(true);
    try {
      setData(await updateAssistantPolicy(spaceId, session, patch));
      say(done, back ? () => { void updateAssistantPolicy(spaceId, session, back).then((next) => { setData(next); say(t("t.changedBack")); }, (cause: unknown) => say(plainError(cause))); } : undefined);
      return true;
    } catch (cause) { say(refused(cause) ? t("t.rulesDenied") : plainError(cause)); return false; } finally { setBusy(false); }
  }, [spaceId, session, say, setData]);
  return { policy, save, busy, canEdit: canManageSpaceSettings(true, space?.role) };
}
type Rules = ReturnType<typeof usePolicy>;

/** Everything a bot can do, to pick from. A name that is not listed can still be typed. */
function Picker({ spaceId, session, title, taken, onPick, onClose }: Scope & { title: string; taken: string[]; onPick: (action: string) => void; onClose: () => void }) {
  const { data, error, loading } = useLoad(() => getAssistantCapabilities(spaceId, session), [spaceId]);
  const [query, setQuery] = React.useState("");
  const words = query.trim().toLowerCase();
  const kits = (data?.prebuilts ?? []).map((kit) => ({ ...kit, operations: kit.operations.filter((name) => !words || `${name} ${actionTitle(name)} ${kit.name} ${kit.description}`.toLowerCase().includes(words)) })).filter((kit) => kit.operations.length);
  const exact = query.trim(), known = (data?.prebuilts ?? []).some((kit) => kit.operations.includes(exact));
  return (
    <Dialog wide title={title} onClose={onClose}>
      <SearchField value={query} onChange={setQuery} placeholder={st("people.pol.search")} />
      {loading && !data ? <Loading /> : <div style={{ maxHeight: "min(420px, 50vh)", overflowY: "auto" }}>
        {kits.map((kit) => <details key={`${kit.name}:${Boolean(words)}`} className="n-details" open={Boolean(words)} style={{ borderTop: "1px solid var(--line)" }}>
          <summary><span>{actionTitle(`x.${kit.name}`).replace(/^Use /, "").replace(/^./, (letter) => letter.toUpperCase())} <span className="n-grey" style={{ fontWeight: 400 }}>{kit.operations.length}</span></span></summary>
          <p className="n-grey n-small" style={{ paddingBottom: 8 }}>{kit.description}</p>
          <div className="n-line" style={{ paddingBottom: 12, gap: 6 }}>{kit.operations.map((name) => <button key={name} type="button" className="n-chip" title={name} disabled={taken.includes(name)} onClick={() => onPick(name)}>{actionTitle(name)}</button>)}</div>
        </details>)}
        {kits.length ? null : <p className="n-grey">{error ? st("people.pol.listFailed") : st("people.pol.noMatch")}</p>}
      </div>}
      {exact && !known && !taken.includes(exact) ? <Button tone="line" style={{ alignSelf: "flex-start", maxWidth: "100%", overflow: "hidden" }} onClick={() => onPick(exact)}>{st("people.pol.use", { name: exact })}</Button> : null}
      <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("people.close")}</Button></div>
    </Dialog>
  );
}

function ActionList({ rules, list, scope, empty }: { rules: Rules; list: List; scope: Scope; empty: string }) {
  const { policy, save, busy, canEdit } = rules;
  const [picking, setPicking] = React.useState(false);
  const never = list === "auto_approved_actions", other: List = never ? "ask_before_actions" : "auto_approved_actions";
  if (policy.error) return <Failed onRetry={() => void policy.reload()}>{st("people.pol.failed")} {policy.error}</Failed>;
  if (!policy.data) return <Loading />;
  const items = policy.data[list] ?? [], others = policy.data[other] ?? [];
  const back = { [list]: items, [other]: others };
  // One action cannot be on both lists: "always ask" would win without a word.
  const add = async (name: string) => { setPicking(false); await save({ [list]: [...new Set([...items, name])], [other]: others.filter((item) => item !== name) }, never ? st("people.pol.wontAsk") : st("people.pol.alwaysAsks"), back); };
  const remove = (name: string) => void save({ [list]: items.filter((item) => item !== name) }, never ? st("people.pol.askAgain") : st("people.pol.takenOff"), { [list]: items });
  const shown = never ? items : items.filter((item) => item !== COMMANDS);
  return (
    <>
      <Rows>{shown.map((name) => <Row key={name} title={<span title={name}>{actionTitle(name)}</span>} sub={actionSource(name) || undefined}>{canEdit ? never ? <Button tone="line" disabled={busy} onClick={() => remove(name)}>{st("people.pol.askMe")}</Button> : <IconButton icon="close" label={st("people.pol.stopAsking", { action: actionTitle(name) })} disabled={busy} onClick={() => remove(name)} /> : null}</Row>)}</Rows>
      {shown.length ? null : <p className="n-grey">{empty}</p>}
      {canEdit ? <Button tone="line" icon="plus" style={{ alignSelf: "flex-start", marginTop: 12 }} onClick={() => setPicking(true)}>{st("people.pol.add")}</Button> : <p className="n-grey n-small" style={{ marginTop: 12 }}>{st("people.pol.onlyAdmin")}</p>}
      {picking ? <Picker {...scope} title={never ? st("people.pol.runFree") : st("people.pol.alwaysWhat")} taken={items} onPick={(name) => void add(name)} onClose={() => setPicking(false)} /> : null}
    </>
  );
}

export function NeverAsk(scope: Scope) {
  const rules = usePolicy(scope), { openPanel } = useSession();
  const none = rules.policy.data?.auto_approved_actions.length === 0;
  if (none && !rules.canEdit) return <Blank title={st("people.pol.allFirst")}>{st("people.pol.allFirstText")}</Blank>;
  return <div style={{ display: "flex", flexDirection: "column", marginTop: 6 }}><p className="n-lead" style={{ marginBottom: 14 }}>{st("people.pol.freeIntro")}</p><ActionList rules={rules} list="auto_approved_actions" scope={scope} empty={st("people.pol.nothingFree")} />
    <span style={{ marginTop: 18 }}><button type="button" className="n-link n-small" onClick={() => openPanel("rules")}>{st("people.pol.limitsAndRules")}</button></span></div>;
}

export function SpaceRules(scope: Scope) {
  const rules = usePolicy(scope), { policy, save, busy, canEdit } = rules, { confirm } = useFeedback();
  if (policy.error) return <Failed onRetry={() => void policy.reload()}>{st("people.pol.failed")} {policy.error}</Failed>;
  if (!policy.data) return <Loading />;
  const { approval_mode: mode, ask_before_actions: always = [], auto_approved_actions: free } = policy.data;
  const alone = mode === "yolo", own = mode === "gate_listed" || mode === "gate_unless_listed";
  return (
    <div className="n-stack">
      <Rows>
        <Row title={st("people.pol.matters")} sub={alone ? st("people.pol.alone") : own ? st("people.pol.own") : free.length ? st("people.pol.except", { count: free.length, n: free.length.toLocaleString(dateLocale()) }) : st("people.pol.first")}>
          <Segment label={st("people.pol.matters")} value={alone ? "alone" : own ? "own" : "ask"} onChange={(next) => {
            if (!canEdit || busy || next === "own") return;
            if (next === "ask") { void save({ approval_mode: "always_ask" }, st("people.pol.firstNow"), alone ? undefined : { approval_mode: mode }); return; }
            confirm({ title: st("people.pol.aheadTitle"), text: st("people.pol.aheadText"), yes: st("people.pol.letThem"), run: async () => { await save({ approval_mode: "yolo" }, st("people.pol.aheadNow")); } });
          }} options={[{ value: "ask", label: st("people.pol.segAsk") }, { value: "alone", label: st("people.pol.segAlone") }, ...(own ? [{ value: "own" as const, label: st("people.pol.segMixed") }] : [])]} />
        </Row>
        <Row title={st("people.pol.commands")} sub={st("people.pol.commandsSub")}><Switch label={st("people.pol.commands")} on={always.includes(COMMANDS)} disabled={!canEdit || busy} onChange={(on) => void save({ ask_before_actions: on ? [...always, COMMANDS] : always.filter((item) => item !== COMMANDS) }, on ? st("people.pol.commandsOn") : st("people.pol.commandsOff"), { ask_before_actions: always })} /></Row>
      </Rows>
      <div><span className="n-label">{st("people.pol.never")}</span><ActionList rules={rules} list="auto_approved_actions" scope={scope} empty={st("people.pol.nothingYet")} /></div>
      <div><span className="n-label">{st("people.pol.always")}</span><ActionList rules={rules} list="ask_before_actions" scope={scope} empty={st("people.pol.nothingYet")} /></div>
    </div>
  );
}
