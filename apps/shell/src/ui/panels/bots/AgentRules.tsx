"use client";

// How much a bot or helper does alone. Kept on the agent that answers, so bots that share one share these rules.

import * as React from "react";
import { getAgentPolicy, getAssistantCapabilities, updateAgentPolicy, type AgentPolicy } from "@/lib/api";
import { Icon } from "../../icons";
import { Button, Failed, Input, Loading, Note, Row, Rows, Switch, radioKeys, useFeedback, useLoad } from "../../kit";
import { asksBeforeCommands, autonomyOf, autonomyPatch, withCommandRule, type Autonomy } from "./logic";
import { useAct, type Scope } from "./parts";

const CHOICES: ReadonlyArray<{ key: Autonomy; title: string; sub: string }> = [
  { key: "always", title: "Ask me every time", sub: "It suggests, you say yes to each step" },
  { key: "listed", title: "Ask unless I said it's fine", sub: "Does what is on the list below, asks for the rest" },
  { key: "granted", title: "Work alone", sub: "Stays inside its apps and limits, asks only past them" },
];

export function AgentRules({ spaceId, session, agentId, name, edit, shared = 0 }: Scope & { agentId: string; name: string; edit: boolean; shared?: number }) {
  const { data: policy, error, reload, setData } = useLoad(() => getAgentPolicy(spaceId, agentId, session), [spaceId, agentId]);
  const { data: abilities } = useLoad(() => getAssistantCapabilities(spaceId, session), [spaceId]);
  const { confirm } = useFeedback();
  const { busy, error: failed, act } = useAct();
  const [picking, setPicking] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const listId = React.useId();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!policy) return <Loading />;
  const list = policy.auto_approved_actions;
  const current: Autonomy = picking ? "listed" : autonomyOf(policy);
  const save = (patch: Partial<AgentPolicy>, done: string, undo?: Partial<AgentPolicy>) =>
    act("save", async () => setData(await updateAgentPolicy(spaceId, agentId, session, patch)), done, undo && (() => void updateAgentPolicy(spaceId, agentId, session, undo).then(setData, () => void reload())));
  const back: Partial<AgentPolicy> = { approval_mode: policy.approval_mode, auto_approved_actions: list };
  const choose = (to: Autonomy) => {
    if (to === current) return;
    setPicking(false);
    if (to === "listed" && list.length === 0) { setPicking(true); if (policy.approval_mode === "yolo") void save({ approval_mode: "always_ask" }, "Saved", back); return; }
    if (to === "granted") {
      confirm({ title: `Let ${name} work alone?`, text: "It will act inside its apps and limits without asking first. You can change this back at any time.", yes: "Let it work alone", run: async () => setData(await updateAgentPolicy(spaceId, agentId, session, autonomyPatch(to, list))) });
      return;
    }
    void save(autonomyPatch(to, list), "Saved", back);
  };
  const add = (action: string) => { if (!action || list.includes(action)) return; void save({ auto_approved_actions: [...list, action] }, "Added", back).then((ok) => { if (ok) { setDraft(""); setPicking(false); } }); };
  return (
    <div className="n-stack">
      <div role="radiogroup" aria-label={`How much ${name} does alone`} className="n-rows" onKeyDown={(event) => radioKeys(event, false)}>
        {CHOICES.map((choice) => (
          <button key={choice.key} type="button" role="radio" aria-checked={current === choice.key} disabled={!edit || Boolean(busy)} className="n-row" onClick={() => choose(choice.key)}
            style={{ width: "100%", border: 0, borderTop: "1px solid var(--line)", textAlign: "start", background: "none", color: "inherit", font: "inherit", cursor: edit ? "pointer" : "default" }}>
            <span className="n-row-text"><span className="n-row-title">{choice.title}</span><span className="n-row-sub">{choice.sub}</span></span>
            <span className="n-row-end" style={{ width: 18 }}>{current === choice.key && <Icon name="check" size={17} />}</span>
          </button>
        ))}
      </div>
      {current === "listed" && (
        <div className="n-stack" style={{ gap: 8 }}>
          <span className="n-label" style={{ margin: 0 }}>Never needs to ask about</span>
          {list.length > 0 && <span className="n-line" style={{ gap: 6 }}>{list.map((action) => <button key={action} type="button" className="n-chip" disabled={!edit || Boolean(busy)} aria-label={`Remove ${action}`} onClick={() => void save({ auto_approved_actions: list.filter((item) => item !== action) }, "Removed", back)}>{action}<Icon name="close" size={12} /></button>)}</span>}
          {edit && <form className="n-line" style={{ flexWrap: "nowrap" }} onSubmit={(event) => { event.preventDefault(); add(draft.trim()); }}>
            <Input list={listId} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Search what it can do" aria-label="Something it may do without asking" />
            <datalist id={listId}>{(abilities?.prebuilts ?? []).flatMap((item) => [item.name, ...item.operations]).filter((item, index, all) => !list.includes(item) && all.indexOf(item) === index).map((item) => <option key={item} value={item} />)}</datalist>
            <Button type="submit" tone="line" busy={busy === "save"} disabled={!draft.trim()}>Add</Button>
          </form>}
        </div>
      )}
      <Rows>
        <Row title="Ask before running commands" sub="On its computer, even when it works alone">
          <Switch label="Ask before running commands" on={asksBeforeCommands(policy)} disabled={!edit || Boolean(busy)} onChange={(on) => void save({ ask_before_actions: withCommandRule(policy, on) }, "Saved", { ask_before_actions: policy.ask_before_actions ?? [] })} />
        </Row>
      </Rows>
      {shared > 0 && <Note>{shared === 1 ? "One other bot answers" : `${shared} other bots answer`} the same way, so this changes {shared === 1 ? "it" : "them"} too.</Note>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}
