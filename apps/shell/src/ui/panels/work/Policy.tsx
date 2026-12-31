"use client";

// The Space's own rules: what runs without asking, what always asks, and how much is left to the bots.

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getAssistantCapabilities, getAssistantPolicy, updateAssistantPolicy, type AssistantPolicy, type SessionCredentials } from "@/lib/api";
import { canManageSpaceSettings } from "@/lib/roles";
import { Button, Dialog, Failed, IconButton, Input, Loading, Row, Rows, SearchField, Segment, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { useSession } from "../../shell/SessionContext";
import { useShell } from "../../shell/ShellData";
import { count } from "./format";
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
      <SearchField value={query} onChange={setQuery} placeholder="Search what bots can do" />
      {loading && !data ? <Loading /> : <div style={{ maxHeight: "min(420px, 50vh)", overflowY: "auto" }}>
        {kits.map((kit) => <details key={`${kit.name}:${Boolean(words)}`} className="n-details" open={Boolean(words)} style={{ borderTop: "1px solid var(--line)" }}>
          <summary><span>{actionTitle(`x.${kit.name}`).replace(/^Use /, "").replace(/^./, (letter) => letter.toUpperCase())} <span className="n-grey" style={{ fontWeight: 400 }}>{kit.operations.length}</span></span></summary>
          <p className="n-grey n-small" style={{ paddingBottom: 8 }}>{kit.description}</p>
          <div className="n-line" style={{ paddingBottom: 12, gap: 6 }}>{kit.operations.map((name) => <button key={name} type="button" className="n-chip" title={name} disabled={taken.includes(name)} onClick={() => onPick(name)}>{actionTitle(name)}</button>)}</div>
        </details>)}
        {kits.length ? null : <p className="n-grey">{error ? "The list of actions did not load. You can type a name." : "Nothing matches that."}</p>}
      </div>}
      {exact && !known && !taken.includes(exact) ? <Button tone="line" style={{ alignSelf: "flex-start", maxWidth: "100%", overflow: "hidden" }} onClick={() => onPick(exact)}>Use “{exact}”</Button> : null}
      <div className="n-dialog-end"><Button size="big" onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}

function ActionList({ rules, list, scope, empty }: { rules: Rules; list: List; scope: Scope; empty: string }) {
  const { policy, save, busy, canEdit } = rules;
  const [picking, setPicking] = React.useState(false);
  const never = list === "auto_approved_actions", other: List = never ? "ask_before_actions" : "auto_approved_actions";
  if (policy.error) return <Failed onRetry={() => void policy.reload()}>The rules did not load. {policy.error}</Failed>;
  if (!policy.data) return <Loading />;
  const items = policy.data[list] ?? [], others = policy.data[other] ?? [];
  const back = { [list]: items, [other]: others };
  // One action cannot be on both lists: "always ask" would win without a word.
  const add = async (name: string) => { setPicking(false); await save({ [list]: [...new Set([...items, name])], [other]: others.filter((item) => item !== name) }, never ? "It won't ask for this again." : "It always asks for this now.", back); };
  const remove = (name: string) => void save({ [list]: items.filter((item) => item !== name) }, never ? "It will ask you again." : "Taken off the list.", { [list]: items });
  const shown = never ? items : items.filter((item) => item !== COMMANDS);
  return (
    <>
      <Rows>{shown.map((name) => <Row key={name} title={<span title={name}>{actionTitle(name)}</span>} sub={actionSource(name) || undefined}>{canEdit ? never ? <Button tone="line" disabled={busy} onClick={() => remove(name)}>Ask me again</Button> : <IconButton icon="close" label={`Stop always asking: ${actionTitle(name)}`} disabled={busy} onClick={() => remove(name)} /> : null}</Row>)}</Rows>
      {shown.length ? null : <p className="n-grey">{empty}</p>}
      {canEdit ? <Button tone="line" icon="plus" style={{ alignSelf: "flex-start", marginTop: 12 }} onClick={() => setPicking(true)}>Add</Button> : <p className="n-grey n-small" style={{ marginTop: 12 }}>Only an owner or admin can change this.</p>}
      {picking ? <Picker {...scope} title={never ? "What may run without asking?" : "What should always ask?"} taken={items} onPick={(name) => void add(name)} onClose={() => setPicking(false)} /> : null}
    </>
  );
}

export function NeverAsk(scope: Scope) {
  const rules = usePolicy(scope), { openPanel } = useSession();
  const none = rules.policy.data?.auto_approved_actions.length === 0;
  if (none && !rules.canEdit) return <Blank title="Everything asks first">Only an owner or admin can let bots do things without asking.</Blank>;
  return <div style={{ display: "flex", flexDirection: "column", marginTop: 6 }}><p className="n-lead" style={{ marginBottom: 14 }}>These run without asking. You can take any of them back.</p><ActionList rules={rules} list="auto_approved_actions" scope={scope} empty="Nothing yet. Bots ask before each step that matters." />
    <span style={{ marginTop: 18 }}><button type="button" className="n-link n-small" onClick={() => openPanel("rules")}>Limits and other rules</button></span></div>;
}

export function SpaceRules(scope: Scope) {
  const rules = usePolicy(scope), { policy, save, busy, canEdit } = rules, { confirm } = useFeedback();
  if (policy.error) return <Failed onRetry={() => void policy.reload()}>The rules did not load. {policy.error}</Failed>;
  if (!policy.data) return <Loading />;
  const { approval_mode: mode, ask_before_actions: always = [], auto_approved_actions: free } = policy.data;
  const alone = mode === "yolo", own = mode === "gate_listed" || mode === "gate_unless_listed";
  return (
    <div className="n-stack">
      <Rows>
        <Row title="When a step matters" sub={alone ? "Bots go ahead inside their apps and limits. What is on the ask list still asks." : own ? "Your Space uses its own mix of the two lists below." : free.length ? `Bots ask first, except for ${count(free.length, "thing")} you allowed.` : "Bots ask first before they pay, send or change things."}>
          <Segment label="When a step matters" value={alone ? "alone" : own ? "own" : "ask"} onChange={(next) => {
            if (!canEdit || busy || next === "own") return;
            if (next === "ask") { void save({ approval_mode: "always_ask" }, "Bots ask first now.", alone ? undefined : { approval_mode: mode }); return; }
            confirm({ title: "Let bots go ahead without asking?", text: "They act inside their apps and limits without a yes from you. You can turn this back at any time.", yes: "Let them go ahead", run: async () => { await save({ approval_mode: "yolo" }, "Bots go ahead on their own now."); } });
          }} options={[{ value: "ask", label: "Ask me" }, { value: "alone", label: "Go ahead" }, ...(own ? [{ value: "own" as const, label: "Mixed" }] : [])]} />
        </Row>
        <Row title="Ask before running commands" sub="Commands run in a closed-off place. Ones that send messages or change other systems always ask."><Switch label="Ask before running commands" on={always.includes(COMMANDS)} disabled={!canEdit || busy} onChange={(on) => void save({ ask_before_actions: on ? [...always, COMMANDS] : always.filter((item) => item !== COMMANDS) }, on ? "Commands ask first now." : "Commands run without asking.", { ask_before_actions: always })} /></Row>
      </Rows>
      <div><span className="n-label">Never ask</span><ActionList rules={rules} list="auto_approved_actions" scope={scope} empty="Nothing yet." /></div>
      <div><span className="n-label">Always ask, whatever else is set</span><ActionList rules={rules} list="ask_before_actions" scope={scope} empty="Nothing yet." /></div>
    </div>
  );
}
