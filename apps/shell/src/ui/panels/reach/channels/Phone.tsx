"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { withOlder } from "../../../live";
import { ASSISTANT_VOICE_CATALOG } from "@naelao/agent-sdk";
import { Button, Empty, Field, Input, Loading, More, Note, Row, Rows, Segment, Select, Switch, TextArea, useFeedback, useLoad } from "../../../kit";
import { CopyText, credits, moment, Problem, useAct, useCall, words, type Call, type Where } from "../common";
import { ACTION, callLine, dollars, hasNumber, lineNote, testWords, type Handler, type Line, type PhoneAction, type PhoneState, type Policy } from "./phone-words";

type Tools = { call: Call; act: ReturnType<typeof useAct>["act"]; busy: string | null; reload: () => Promise<void> };
/** Runs one phone action and shows the new state. */
const useDo = ({ call, act, reload }: Tools) => (action: string, args: Record<string, unknown> = {}, done?: string) => act(action, async () => { const result = await call<Record<string, unknown>>(action, args, true); await reload(); return result; }, done);

/** What needs a yes, asked once and in words. */
function useAsk(tools: Tools) {
  const { confirm, say } = useFeedback();
  return (title: string, text: string, yes: string, action: string, args: Record<string, unknown> = {}, done = st("bots.ph.done"), red = false) => confirm({ title, text, yes, red, run: async () => { await tools.call(action, { confirm: true, ...args }, true); await tools.reload(); say(done); } });
}

export function Phone({ state, canManage, onTurnOn, onChange, ...where }: Where & { state: PhoneState; canManage: boolean; onTurnOn: () => Promise<void>; onChange: () => Promise<void> }) {
  const call = useCall(where);
  const { busy, error, act } = useAct();
  const tools: Tools = { call, act, busy, reload: onChange };
  const ask = useAsk(tools);
  const phone = hasNumber(state) ? state.phone : null;
  const lines = state.extension_lines ?? [];
  const calls = [...(state.recent_telnyx_extension_calls ?? []), ...(state.recent_twilio_extension_calls ?? [])].sort((a, b) => (b.started_at ?? 0) - (a.started_at ?? 0));
  return (
    <div className="n-stack">
      {!state.enabled && <Row title={st("bots.allowCalls")} sub={st("bots.allowCalls.b")}><Switch on={false} disabled={busy !== null} label={st("bots.allowCalls")} onChange={() => void act("on", onTurnOn, st("bots.phoneAllowed"))} /></Row>}
      {(state.legacy_numbers ?? []).map((line) => <Note key={line.id} tone="warn"><span className="n-line">{st("bots.oldSetup", { number: line.phone_number })}<Button size="small" tone="line" onClick={() => ask(st("bots.moveQ", { number: line.phone_number }), st("bots.moveText"), st("bots.moveIt"), "phone-import", { number_sid: line.provider_number_sid, legacy_binding_id: line.id }, st("bots.numberMoved"))}>{st("bots.moveIt")}</Button></span></Note>)}
      {phone ? <YourNumber phone={phone} state={state} tools={tools} /> : state.enabled && <GetNumber state={state} tools={tools} canManage={canManage} />}
      <Problem>{error}</Problem>
      {lines.map((line) => <ClientLine key={line.id} line={line} state={state} tools={tools} />)}
      {calls.length > 0 && <More title={st("bots.callsWeek")}><Rows>{calls.map((item, index) => <Row key={index} title={item.caller_hint ?? st("bots.unknownCaller")} sub={`${moment(item.started_at === null ? null : item.started_at * 1000)}, ${callLine(item)}`} />)}</Rows></More>}
    </div>
  );
}

function YourNumber({ phone, state, tools }: { phone: NonNullable<PhoneState["phone"]>; state: PhoneState; tools: Tools }) {
  const run = useDo(tools);
  const ask = useAsk(tools);
  const { busy } = tools;
  const [code, setCode] = React.useState<{ code: string; expires_at: number; session_id: string; phone_number: string; max_charge_credits?: number } | null>(null);
  const [transfer, setTransfer] = React.useState(phone.policy.transferTo ?? "");
  const [checked, setChecked] = React.useState("");
  const telnyx = phone.provider === "telnyx", managed = telnyx && phone.payer === "managed";
  const policy = (next: Partial<Policy>, done: string) => run("phone-policy", { policy: { ...phone.policy, ...next } }, done);
  const rates = state.managed_rates;
  const most = managed && rates ? Math.ceil(phone.policy.maxCallSeconds / 60) * rates.call_credits_per_minute : null;
  const getCode = () => void run("phone-live", { confirm: true, ...(managed ? { confirmed_price_version: state.managed_price_version, confirmed_max_charge_credits: most } : {}), ...(code ? { session_id: code.session_id } : {}) }).then((result) => { if (result) setCode(result as unknown as NonNullable<typeof code>); });
  const { confirm } = useFeedback();
  return (
    <>
      <p className="n-lead"><strong style={{ color: "var(--ink)" }}>{phone.phone_number ?? st("bots.yourNumber")}</strong>{phone.status === "active" ? managed ? st("bots.paidCredits") : st("bots.paidDirect") : `, ${words(phone.status).toLowerCase()}`}</p>
      {phone.status === "active" && <>
        <Rows>
          <Row title={st("bots.callBot")} sub={st("bots.callBot.b")}><Button tone="line" busy={busy === "phone-live"} disabled={!state.enabled || (managed && (most === null || !state.managed_price_version))} onClick={() => managed && most !== null ? confirm({ title: st("bots.holdQ", { credits: credits(most) }), text: st("bots.holdText", { minutes: Math.round(phone.policy.maxCallSeconds / 60) }), yes: st("bots.getTheCode"), run: getCode }) : getCode()}>{st("bots.getCode")}</Button></Row>
          <Row title={st("bots.voicemail")} sub={st("bots.voicemail.b")}><Switch on={phone.policy.voicemail} disabled={busy !== null} label={st("bots.voicemail")} onChange={(on) => on ? confirm({ title: st("bots.recordQ"), text: st("bots.record.text"), yes: st("bots.turnOn"), run: async () => { await policy({ voicemail: true }, st("bots.vmOn")); } }) : void policy({ voicemail: false }, st("bots.vmOff"))} /></Row>
          <Row title={st("bots.speech")} sub={st("bots.speech.b")}><Switch on={phone.policy.allowSpeechInput === true} disabled={busy !== null} label={st("bots.speech")} onChange={(on) => on ? confirm({ title: st("bots.speechQ"), text: st("bots.speech.text"), yes: st("bots.turnOn"), run: async () => { await policy({ allowSpeechInput: true }, st("bots.speechOn")); } }) : void policy({ allowSpeechInput: false }, st("bots.speechOff"))} /></Row>
          <Row title={st("bots.codes")} sub={st("bots.codes.b")}><Switch on={phone.policy.allowWebsiteVerification === true} disabled={busy !== null} label={st("bots.codes")} onChange={(on) => void policy({ allowWebsiteVerification: on }, st("bots.saved"))} /></Row>
        </Rows>
        {code && <Note role="status"><div className="n-stack" style={{ gap: 8 }}><span>{st("bots.codeCall", { number: code.phone_number, time: moment(code.expires_at * 1000) }).split("{code}")[0]}<strong style={{ fontSize: 17 }}>{code.code}</strong>{st("bots.codeCall", { number: code.phone_number, time: moment(code.expires_at * 1000) }).split("{code}")[1]}</span><Button size="small" tone="line" style={{ alignSelf: "flex-start" }} onClick={() => void run("phone-live-end", { confirm: true }, st("bots.codeDead")).then((result) => { if (result) setCode(null); })}>{st("bots.endIt")}</Button></div></Note>}
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void policy({ transferTo: transfer.trim() || null }, st("bots.saved")); }}>
          <Field label={st("bots.passTo")}><span className="n-line" style={{ flexWrap: "nowrap" }}><Input inputMode="tel" placeholder="+1 555 0100" value={transfer} onChange={(event) => setTransfer(event.target.value)} />{transfer.trim() !== (phone.policy.transferTo ?? "") && <Button tone="line" type="submit" busy={busy === "phone-policy"}>{st("bots.save")}</Button>}</span></Field>
        </form>
        <Outgoing phone={phone} state={state} tools={tools} />
      </>}
      {phone.status === "configuring" && telnyx && !["pending", "uncertain"].includes(state.telnyx_order?.status ?? "") && (
        <Note><div className="n-stack" style={{ gap: 10 }}>
          {phone.provider_number_id && (state.telnyx_webhook_url ? <><span>{st("bots.telnyxSteps")}</span><CopyText text={state.telnyx_webhook_url} label={st("bots.copyAddr")} /></> : <span>{st("bots.addrNotReady")}</span>)}
          <span className="n-line">{phone.provider_number_id && <Button tone="dark" size="small" busy={busy === "phone-telnyx-activate"} disabled={!state.telnyx_webhook_url} onClick={() => void run("phone-telnyx-activate", { confirm: true }, st("bots.numberWorks"))}>{st("bots.checkOn")}</Button>}<Button size="small" onClick={() => ask(st("bots.stopQ"), st("bots.stopText"), st("bots.stop"), "phone-telnyx-cancel", {}, st("bots.setupStopped"), true)}>{st("bots.stopSetup")}</Button></span>
        </div></Note>
      )}
      {!telnyx && ["configuring", "indeterminate", "failed"].includes(phone.status) && (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); ask(st("bots.isYoursQ"), st("bots.isYours.text"), st("bots.yesUse"), "phone-reconcile-number", { provider_checked: true, number_sid: checked.trim() }, st("bots.numberChecked")); }}>
          <Note tone="warn">{st("bots.unfinished")}</Note>
          <Field label={st("bots.numberId")}><Input placeholder="PN..." value={checked} onChange={(event) => setChecked(event.target.value)} /></Field>
          <Button tone="line" type="submit" disabled={!checked.trim()} style={{ alignSelf: "flex-start" }}>{st("bots.useNumber")}</Button>
        </form>
      )}
      <More title={st("bots.clientsCall")}>
        <p className="n-grey">{st("bots.clientsCall.p")}</p>
        <PickHandler handlers={state.phone_handler_candidates ?? []} busy={busy === "phone-handler"} onSave={(handler) => ask(st("bots.letAnswerQ", { name: handler.name }), st("bots.fromNow"), st("bots.useIt"), "phone-handler", { installation_id: handler.installation_id, handler_sha256: handler.handler_sha256 }, st("bots.answersNow", { name: handler.name }))} />
      </More>
      <More title={st("bots.company")}>
        {telnyx ? <>
          {phone.status === "active" && phone.capabilities.voice === true && <div className="n-line"><span className="n-row-text">{phone.capabilities.call_cost_webhooks === true ? st("bots.costReported") : st("bots.costNot")}</span><Button size="small" tone="line" busy={busy === "phone-telnyx-cost-status"} onClick={() => void run("phone-telnyx-cost-status", {}, st("bots.checked"))}>{st("bots.check")}</Button></div>}
          {phone.payer === "byo" && phone.status === "active" && (state.telnyx_agentport_shared || ["revoking", "unknown"].includes(state.telnyx_agentport_link_status ?? "")
            ? <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask(st("bots.unshareQ"), st("bots.unshare.text"), st("bots.stopSharing"), "phone-agentport-unlink", {}, st("bots.noLongerShared"), true)}>{st("bots.unshareBtn")}</Button>
            : <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask(st("bots.shareQ"), st("bots.share.text"), st("bots.share"), "phone-agentport-share", {}, st("bots.shared"))}>{st("bots.shareBtn")}</Button>)}
          {["active", "billing_hold", "indeterminate"].includes(phone.status) && <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask(managed ? st("bots.giveUpQ") : st("bots.discQ"), managed ? st("bots.giveUp.text") : st("bots.disc.text"), managed ? st("bots.giveItUp") : st("bots.disconnect"), "phone-telnyx-detach", phone.status !== "active" ? { provider_checked: true } : {}, st("bots.numberGone"), true)}>{managed ? st("bots.giveUpThis") : st("bots.discThis")}</Button>}
          <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask(st("bots.rmKeyQ"), st("bots.rmKey.text"), st("bots.remove"), "phone-telnyx-remove", {}, st("bots.keyRemoved"), true)}>{st("bots.rmKeyBtn")}</Button>
        </> : <>
          <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask(st("bots.discQ"), st("bots.twStays"), st("bots.disconnect"), "phone-detach", {}, st("bots.numberDisc"), true)}>{st("bots.discKeep")}</Button>
          <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask(st("bots.forGoodQ"), st("bots.forGood.text"), st("bots.giveItUp"), "phone-release", {}, st("bots.numberGivenUp"), true)}>{st("bots.giveUpThis")}</Button>
        </>}
      </More>
    </>
  );
}

type Page = { data: PhoneAction[]; next_cursor: string | null; paged?: boolean };
function useHistory(call: Call, action: string, deps: React.DependencyList) {
  const { data, reload, setData } = useLoad(() => call<Page>(action), [call, action, ...deps], { merge: (shown, fresh) => shown.paged ? { data: withOlder(fresh.data, shown.data, (item) => item.id), next_cursor: shown.next_cursor, paged: true } : fresh });
  const more = async () => { if (!data?.next_cursor) return; const page = await call<Page>(action, { before: data.next_cursor }); setData({ data: [...data.data, ...page.data], next_cursor: page.next_cursor, paged: true }); };
  return { rows: data?.data ?? [], hasMore: Boolean(data?.next_cursor), more, reload };
}

/** Nothing goes out by itself: write, then approve, then send. */
function Outgoing({ phone, state, tools }: { phone: NonNullable<PhoneState["phone"]>; state: PhoneState; tools: Tools }) {
  const { call, act, busy } = tools;
  const { confirm, say } = useFeedback();
  const out = useHistory(call, "phone-actions", [state]);
  const inn = useHistory(call, "phone-events", [state]);
  const [form, setForm] = React.useState({ kind: "sms", to: "", text: "", dtmf: "" });
  const [body, setBody] = React.useState<{ id: string; text: string } | null>(null);
  const [receipt, setReceipt] = React.useState("");
  const telnyx = phone.provider === "telnyx", managed = telnyx && phone.payer === "managed";
  const run = (action: string, args: Record<string, unknown>, done: string) => act(`${action}:${String(args.id ?? "")}`, async () => { const result = await call<Record<string, unknown>>(action, args, true); await out.reload(); return result; }, done);
  const approve = (item: PhoneAction) => {
    const go = () => run(telnyx ? "phone-telnyx-approve" : "phone-approve", { id: item.id, ...(telnyx ? { confirm: true } : {}), ...(managed ? { confirmed_price_version: item.managed_price_version, confirmed_max_charge_credits: item.managed_reserved_credits } : {}) }, st("bots.apOk"));
    if (managed && item.managed_reserved_credits != null) confirm({ title: st("bots.approveUpTo", { credits: credits(item.managed_reserved_credits) }), yes: st("bots.approve"), run: async () => { await go(); } }); else void go();
  };
  const send = (item: PhoneAction) => confirm({ title: item.kind === "call" ? st("bots.callQ", { recipient: String(item.recipient) }) : st("bots.textQ", { recipient: String(item.recipient) }), text: st("bots.goesOut"), yes: item.kind === "call" ? st("bots.callNow") : st("bots.send"), run: async () => { await call(telnyx ? "phone-telnyx-send" : "phone-send", { id: item.id, ...(telnyx ? { confirm: true } : {}) }, true); await out.reload(); say(t("t.sent")); } });
  const cost = async (item: PhoneAction) => { const result = await run(telnyx ? "phone-telnyx-cost" : "phone-twilio-cost", { id: item.id, confirm: true }, ""); if (result) say(result.status === "observed" ? t("t.cost", { amount: String(result.amount), currency: String(result.currency) }) : t("t.costUnknown")); };
  const stuck = out.rows.some((item) => ["sending", "indeterminate"].includes(item.status));
  return (
    <>
      <More title={st("bots.textOrCallTitle")}>
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("phone-draft", { ...form }, st("bots.draftWaits")).then((result) => { if (result) setForm({ ...form, to: "", text: "", dtmf: "" }); }); }}>
          {!telnyx && <Segment label={st("bots.textOrCall")} value={form.kind} onChange={(kind) => setForm({ ...form, kind })} options={[{ value: "sms", label: st("bots.text") }, { value: "call", label: st("bots.call") }]} />}
          <Field label={st("bots.to")}><Input inputMode="tel" placeholder="+1 555 0100" value={form.to} onChange={(event) => setForm({ ...form, to: event.target.value })} /></Field>
          <Field label={form.kind === "call" ? st("bots.says") : st("bots.message")}><TextArea rows={2} value={form.text} onChange={(event) => setForm({ ...form, text: event.target.value })} /></Field>
          {form.kind === "call" && <Field label={st("bots.dtmf")} hint={st("bots.dtmf.h")}><Input value={form.dtmf} onChange={(event) => setForm({ ...form, dtmf: event.target.value })} /></Field>}
          <Button tone="line" type="submit" busy={busy === "phone-draft:"} disabled={!state.enabled || !form.to.trim() || !form.text.trim()} style={{ alignSelf: "flex-start" }}>{st("bots.saveDraft")}</Button>
        </form>
      </More>
      {out.rows.length > 0 && <Rows label={st("bots.goingOut")}>{out.rows.map((item) => (
        <Row key={item.id} title={item.kind === "call" ? st("bots.callTo", { recipient: item.recipient ?? st("bots.unknown") }) : st("bots.textTo", { recipient: item.recipient ?? st("bots.unknown") })} sub={`${ACTION[item.status] ?? words(item.status)}${item.managed_charge_credits != null ? `, ${credits(item.managed_charge_credits)}` : ""}`}>
          {item.status === "draft" && <Button tone="line" disabled={busy !== null} onClick={() => approve(item)}>{st("bots.approve")}</Button>}
          {item.status === "approved" && <Button tone="dark" disabled={busy !== null} onClick={() => send(item)}>{st("bots.send")}</Button>}
          {item.status === "sent" && (!telnyx || item.kind === "sms") && <Button size="small" disabled={busy !== null} onClick={() => void cost(item)}>{st("bots.whatCost")}</Button>}
          {["sending", "indeterminate"].includes(item.status) && <><Button size="small" disabled={!receipt.trim() || busy !== null} onClick={() => void run(telnyx ? "phone-telnyx-reconcile" : "phone-reconcile", { id: item.id, confirm: true, provider_checked: true, outcome: "sent", provider_sid: receipt.trim() }, st("bots.markedSent"))}>{st("bots.wentOut")}</Button>{!telnyx && <Button size="small" disabled={busy !== null} onClick={() => confirm({ title: st("bots.notOutQ"), text: st("bots.notOut.text"), yes: st("bots.itDidnt"), run: async () => { await run("phone-reconcile", { id: item.id, provider_checked: true, outcome: "not_sent" }, st("bots.markedNot")); } })}>{st("bots.itDidntBtn")}</Button>}</>}
        </Row>
      ))}</Rows>}
      {stuck && <Field label={st("bots.idOf")} hint={st("bots.idOf.h")}><Input placeholder={telnyx ? st("bots.telnyxMsgId") : st("bots.orSm")} value={receipt} onChange={(event) => setReceipt(event.target.value)} /></Field>}
      {out.hasMore && <Button size="small" onClick={() => void act("more-out", out.more)}>{st("bots.older")}</Button>}
      {inn.rows.length > 0 && <Rows label={st("bots.cameIn")}>{inn.rows.map((item) => (
        <React.Fragment key={item.id}><Row title={st("bots.xFrom", { kind: words(item.kind), sender: item.sender ?? st("bots.unknown") })} sub={words(item.status)} onOpen={() => body?.id === item.id ? setBody(null) : void act("read", async () => { const result = await call<{ body: unknown }>("phone-event", { id: item.id }, true); setBody({ id: item.id, text: plainBody(result.body) }); })} />{body?.id === item.id && <pre className="n-pre" style={{ marginBottom: 10 }}>{body.text}</pre>}</React.Fragment>
      ))}</Rows>}
      {inn.hasMore && <Button size="small" onClick={() => void act("more-in", inn.more)}>{st("bots.older")}</Button>}
    </>
  );
}
const plainBody = (body: unknown): string => {
  const record = body && typeof body === "object" ? body as Record<string, unknown> : null;
  const text = record?.text ?? record?.Body ?? record?.transcription;
  return typeof text === "string" && text ? text : JSON.stringify(body, null, 2);
};

function PickHandler({ handlers, busy, current, onSave }: { handlers: Handler[]; busy: boolean; current?: string | null; onSave: (handler: Handler) => void }) {
  const [id, setId] = React.useState(current ?? "");
  const picked = handlers.find((item) => item.installation_id === id);
  if (handlers.length === 0) return <p className="n-small n-grey">{st("bots.noPhoneAddon")}</p>;
  return <div className="n-line" style={{ flexWrap: "nowrap" }}><Select aria-label={st("bots.whoAns")} value={picked ? id : ""} onChange={(event) => setId(event.target.value)}><option value="">{st("bots.chooseWho")}</option>{handlers.map((item) => <option key={item.installation_id} value={item.installation_id}>{item.name} {item.version}</option>)}</Select><Button tone="line" busy={busy} disabled={!picked} onClick={() => picked && onSave(picked)}>{st("bots.useIt")}</Button></div>;
}

const VOICES = ASSISTANT_VOICE_CATALOG.filter((voice) => voice.modelClass === "economy" && voice.sampleRate === 16_000);
type Trial = "call.received" | "call.digits" | "call.speech" | "transcript.final";
/** A number that only clients use. An add-on answers it. */
function ClientLine({ line, state, tools }: { line: Line; state: PhoneState; tools: Tools }) {
  const run = useDo(tools);
  const ask = useAsk(tools);
  const { confirm } = useFeedback();
  const handlers = state.phone_handler_candidates ?? [];
  const note = lineNote(line, handlers);
  const telnyx = line.provider === "telnyx";
  const speech: Trial = telnyx ? "transcript.final" : "call.speech";
  const [trial, setTrial] = React.useState<Trial>("call.received");
  const [input, setInput] = React.useState("");
  const [said, setSaid] = React.useState("");
  const ceiling = state.telnyx_extension_voice_limits?.max_estimated_audio_cost_usd;
  const policy = (next: Partial<Policy>, done: string) => run("phone-policy", { binding_id: line.id, policy: { ...line.policy, ...next } }, done);
  const ready = trial === "call.received" || (trial === "call.digits" ? /^\d{1,8}$/.test(input) : Boolean(input.trim()));
  return (
    <section className="n-stack">
      <Rows label={st("bots.forClients")}><Row title={line.phone_number ?? st("bots.clientNumber")} sub={note.text}><Button onClick={() => ask(st("bots.takeNumberQ"), st("bots.takeNumber.text"), st("bots.takeItOut"), "phone-detach", { binding_id: line.id }, st("bots.numberOut"), true)}>{st("bots.remove")}</Button></Row></Rows>
      <PickHandler handlers={handlers} current={line.installation_id} busy={tools.busy === "phone-handler"} onSave={(handler) => ask(st("bots.letAnswerQ", { name: handler.name }), st("bots.getsEvery"), st("bots.useIt"), "phone-handler", { binding_id: line.id, installation_id: handler.installation_id, handler_sha256: handler.handler_sha256 }, st("bots.answersNow", { name: handler.name }))} />
      {telnyx && line.policy && <>
        <Row title={st("bots.talkWith")} sub={state.telnyx_extension_voice_limits?.streaming_enabled ? st("bots.agreeFirst") : st("bots.notAvail")}><Switch on={line.policy.allowTelnyxExtensionVoice === true} disabled={tools.busy !== null} label={st("bots.talkWith")} onChange={(on) => on ? confirm({ title: st("bots.letTalkQ"), text: `${st("bots.everyAgree")} ${ceiling == null ? st("bots.noCeiling") : st("bots.ceiling", { cost: dollars(ceiling * 100) })}`, yes: st("bots.turnOn"), run: async () => { await policy({ allowTelnyxExtensionVoice: true }, st("bots.saved")); } }) : void policy({ allowTelnyxExtensionVoice: false }, st("bots.saved"))} /></Row>
        <Field label={st("bots.voiceNew")}><Select value={line.policy.extensionVoiceProfileId ?? "economy-eve"} onChange={(event) => void policy({ extensionVoiceProfileId: event.target.value }, st("bots.savedNew"))}>{VOICES.map((voice) => <option key={voice.id} value={voice.id}>{voice.name.replace(" · ", ", ")}</option>)}</Select></Field>
      </>}
      {note.ready && <More title={st("bots.tryACall")}>
        <Segment<Trial> label={st("bots.callerDoes")} value={trial} onChange={(next) => { setTrial(next); setInput(""); setSaid(""); }} options={[{ value: "call.received", label: st("bots.calls") }, { value: "call.digits", label: st("bots.presses") }, { value: speech, label: st("bots.talks") }]} />
        {trial !== "call.received" && <Input aria-label={st("bots.callerDoes")} placeholder={trial === "call.digits" ? "1" : st("bots.needClean")} inputMode={trial === "call.digits" ? "numeric" : "text"} maxLength={trial === "call.digits" ? 8 : 2000} value={input} onChange={(event) => setInput(event.target.value)} />}
        <Button tone="line" style={{ alignSelf: "flex-start" }} busy={tools.busy === "phone-handler-test"} disabled={!ready} onClick={() => void run("phone-handler-test", { binding_id: line.id, event_type: trial, ...(trial === "call.digits" ? { digits: input } : trial === "call.received" ? {} : { input }) }).then((result) => { if (result) setSaid(testWords(result)); })}>{st("bots.tryIt")}</Button>
        {said && <pre className="n-pre">{said}</pre>}
        <p className="n-small n-grey">{st("bots.nobodyCalled")}</p>
      </More>}
    </section>
  );
}

interface Found { phone_number: string; country_code: string; number_type: string | null; locality: string | null; region: string | null; upfront_cost_minor: number; monthly_cost_minor: number; currency: string }
function GetNumber({ state, tools, canManage }: { state: PhoneState; tools: Tools; canManage: boolean }) {
  const { call, act, busy, reload } = tools;
  const run = useDo(tools);
  const ask = useAsk(tools);
  const { confirm, say } = useFeedback();
  const [company, setCompany] = React.useState<"twilio" | "telnyx">("twilio");
  const [form, setForm] = React.useState({ account: "", token: "", sid: "", country: "US", number: "", key: "", publicKey: "", numberId: "", type: "" });
  const [found, setFound] = React.useState<Found[] | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  const text = (key: keyof typeof form, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => <Field label={label}><Input autoComplete="off" {...extra} value={form[key]} onChange={(event) => set({ [key]: event.target.value })} /></Field>;
  const buy = (title: string, action: string, args: Record<string, unknown>) => confirm({ title, text: st("bots.buyText"), yes: st("bots.buyIt"), run: async () => { await call(action, { ...args, confirm: true }, true); await reload(); say(t("t.numberComing")); } });
  const twilioPrice = () => act("price", async () => { const quote = await call<{ quote_id: string; monthly_cost_minor: number }>("phone-quote", { country: form.country, phone_number: form.number.trim() }, true); buy(st("bots.buyMonth", { number: form.number.trim(), price: dollars(quote.monthly_cost_minor) }), "phone-purchase", { quote_id: quote.quote_id, confirm_monthly_cost_minor: quote.monthly_cost_minor }); });
  const telnyxPrice = (item: Found) => act(item.phone_number, async () => { const quote = await call<{ quote_id: string; phone_number: string; upfront_cost_minor: number; monthly_cost_minor: number; currency: string }>("phone-telnyx-quote", { country: item.country_code, phone_number: item.phone_number }, true); buy(st("bots.buyOnce", { number: quote.phone_number, upfront: dollars(quote.upfront_cost_minor, quote.currency), monthly: dollars(quote.monthly_cost_minor, quote.currency) }), "phone-telnyx-order", { quote_id: quote.quote_id, confirm_upfront_cost_minor: quote.upfront_cost_minor, confirm_monthly_cost_minor: quote.monthly_cost_minor }); });
  if (!canManage) return <Empty title={st("bots.noPhoneNum")}>{st("bots.ownerCan")}</Empty>;
  const rates = state.managed_rates, version = state.managed_price_version;
  return (
    <div className="n-stack">
      {state.telnyx_order && ["uncertain", "pending"].includes(state.telnyx_order.status) && <Note tone="warn"><span className="n-line">{st("bots.orderOpen", { number: state.telnyx_order.phone_number })}<Button size="small" tone="line" busy={busy === "phone-telnyx-order-reconcile"} onClick={() => void run("phone-telnyx-order-reconcile", { operation_id: state.telnyx_order!.operation_id }, st("bots.checked"))}>{st("bots.checkAgain")}</Button></span></Note>}
      {state.telnyx_release && ["submitting", "uncertain"].includes(state.telnyx_release.status) && <Note>{st("bots.releasing", { number: state.telnyx_release.phone_number, when: state.telnyx_release.next_reconcile_at ? moment(state.telnyx_release.next_reconcile_at) : st("bots.soon") })}</Note>}
      <p className="n-lead">{st("bots.ownAccount")}</p>
      <Segment label={st("bots.phoneCo")} value={company} onChange={setCompany} options={[{ value: "twilio", label: "Twilio" }, { value: "telnyx", label: "Telnyx" }]} />
      {company === "twilio" ? <>
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("phone-credentials", { account_sid: form.account.trim(), auth_token: form.token }, st("bots.acctSaved")).then((result) => { if (result) set({ token: "" }); }); }}>
          {text("account", st("bots.acctSid"), { placeholder: "AC..." })}{text("token", st("bots.authToken"), { type: "password", autoComplete: "new-password" })}
          <Button tone="line" type="submit" busy={busy === "phone-credentials"} disabled={!form.account.trim() || !form.token} style={{ alignSelf: "flex-start" }}>{st("bots.saveAcct")}</Button>
        </form>
        <More title={st("bots.haveNumber")}>{text("sid", st("bots.numberId"), { placeholder: "PN..." })}<Button tone="line" disabled={!form.sid.trim()} style={{ alignSelf: "flex-start" }} onClick={() => ask(st("bots.useHereQ"), st("bots.useHere.text"), st("bots.useIt"), "phone-import", { number_sid: form.sid.trim() }, st("bots.numberWorks"))}>{st("bots.useNumber")}</Button></More>
        <More title={st("bots.buyNumber")}>{text("country", st("bots.country"), { maxLength: 2 })}{text("number", st("bots.numberWant"), { inputMode: "tel", placeholder: "+1 555 0100" })}<Button tone="line" busy={busy === "price"} disabled={!form.number.trim()} style={{ alignSelf: "flex-start" }} onClick={() => void twilioPrice()}>{st("bots.seePrice")}</Button></More>
      </> : <>
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("phone-telnyx-configure", { api_key: form.key, public_key: form.publicKey.trim(), number_id: form.numberId.trim() }, st("bots.acctChecked")).then((result) => { if (result) set({ key: "" }); }); }}>
          {text("key", st("bots.apiKey"), { type: "password", autoComplete: "new-password" })}{text("publicKey", st("bots.whKey"))}{text("numberId", st("bots.numberId"), { inputMode: "numeric" })}
          <div className="n-line"><Button tone="line" type="submit" busy={busy === "phone-telnyx-configure"} disabled={!form.key || !form.publicKey.trim() || !form.numberId.trim()}>{st("bots.saveAcct")}</Button><Button busy={busy === "phone-telnyx-status"} onClick={() => void run("phone-telnyx-status").then((result) => result && say(result.configured ? t("t.numberReady", { number: String(result.phone_number) }) : t("t.noTelnyx")))}>{st("bots.checkIt")}</Button><Button onClick={() => ask(st("bots.forBotQ"), st("bots.forBot.text"), st("bots.useIt"), "phone-telnyx-stage", {}, st("bots.oneMore"))}>{st("bots.useNumber")}</Button></div>
        </form>
        <More title={st("bots.buyNumber")}>
          <div className="n-grid">{text("country", st("bots.country"), { maxLength: 2 })}<Field label={st("bots.kind")}><Select value={form.type} onChange={(event) => set({ type: event.target.value })}><option value="">{st("bots.any")}</option><option value="local">{st("bots.local")}</option><option value="toll_free">{st("bots.tollFree")}</option><option value="mobile">{st("bots.mobile")}</option><option value="national">{st("bots.national")}</option><option value="shared_cost">{st("bots.sharedCost")}</option></Select></Field></div>
          <Button tone="line" busy={busy === "search"} style={{ alignSelf: "flex-start" }} onClick={() => void act("search", async () => setFound((await call<{ numbers?: Found[] }>("phone-telnyx-search", { country: form.country.toUpperCase(), ...(form.type ? { number_type: form.type } : {}) }, true)).numbers ?? []))}>{st("bots.findNumbers")}</Button>
          {found && (found.length === 0 ? <p className="n-grey">{st("bots.noNumbers")}</p> : <Rows>{found.map((item) => <Row key={item.phone_number} title={item.phone_number} sub={st("bots.foundSub", { place: item.locality ?? item.region ?? item.country_code, monthly: dollars(item.monthly_cost_minor, item.currency), upfront: dollars(item.upfront_cost_minor, item.currency) })}><Button tone="line" size="small" busy={busy === item.phone_number} onClick={() => void telnyxPrice(item)}>{st("bots.buy")}</Button></Row>)}</Rows>)}
        </More>
        {state.managed_available && rates && version && <More title={st("bots.naelaoPays")}><p className="n-grey">{st("bots.rates", { rent: credits(rates.rental_credits_per_month), sms: credits(rates.sms_credits_per_segment), call: credits(rates.call_credits_per_minute) })}</p><Button tone="line" disabled={!form.numberId.trim()} style={{ alignSelf: "flex-start" }} onClick={() => ask(st("bots.pricesQ"), st("bots.prices.text", { rent: credits(rates.rental_credits_per_month) }), st("bots.useIt"), "phone-telnyx-managed-stage", { number_id: form.numberId.trim(), confirmed_price_version: version, confirmed_rental_credits_per_month: rates.rental_credits_per_month, confirmed_sms_credits_per_segment: rates.sms_credits_per_segment, confirmed_call_credits_per_minute: rates.call_credits_per_minute }, st("bots.oneMore"))}>{st("bots.useAbove")}</Button></More>}
      </>}
    </div>
  );
}
