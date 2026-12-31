"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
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
  return (title: string, text: string, yes: string, action: string, args: Record<string, unknown> = {}, done = "Done", red = false) => confirm({ title, text, yes, red, run: async () => { await tools.call(action, { confirm: true, ...args }, true); await tools.reload(); say(done); } });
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
      {!state.enabled && <Row title="Allow calls and texts" sub="Turn this on first. It doesn't buy a number."><Switch on={false} disabled={busy !== null} label="Allow calls and texts" onChange={() => void act("on", onTurnOn, "Phone is allowed")} /></Row>}
      {(state.legacy_numbers ?? []).map((line) => <Note key={line.id} tone="warn"><span className="n-line">{line.phone_number} still uses the old setup.<Button size="small" tone="line" onClick={() => ask(`Move ${line.phone_number}?`, "Calls don't work until you choose who answers. You can't go back to the old setup.", "Move it", "phone-import", { number_sid: line.provider_number_sid, legacy_binding_id: line.id }, "The number is moved")}>Move it</Button></span></Note>)}
      {phone ? <YourNumber phone={phone} state={state} tools={tools} /> : state.enabled && <GetNumber state={state} tools={tools} canManage={canManage} />}
      <Problem>{error}</Problem>
      {lines.map((line) => <ClientLine key={line.id} line={line} state={state} tools={tools} />)}
      {calls.length > 0 && <More title="Calls from clients in the last 7 days"><Rows>{calls.map((item, index) => <Row key={index} title={item.caller_hint ?? "Unknown caller"} sub={`${moment(item.started_at === null ? null : item.started_at * 1000)}, ${callLine(item)}`} />)}</Rows></More>}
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
      <p className="n-lead"><strong style={{ color: "var(--ink)" }}>{phone.phone_number ?? "Your number"}</strong>{phone.status === "active" ? `, paid ${managed ? "with credits" : "straight to your phone company"}` : `, ${words(phone.status).toLowerCase()}`}</p>
      {phone.status === "active" && <>
        <Rows>
          <Row title="Call your bot" sub="Get a code, call the number and type it in"><Button tone="line" busy={busy === "phone-live"} disabled={!state.enabled || (managed && (most === null || !state.managed_price_version))} onClick={() => managed && most !== null ? confirm({ title: `Hold ${credits(most)} for this call?`, text: `That is the most a call of ${Math.round(phone.policy.maxCallSeconds / 60)} minutes can cost. You pay for the minutes you use.`, yes: "Get the code", run: getCode }) : getCode()}>Get a code</Button></Row>
          <Row title="Voicemail" sub="Records callers who leave a message and writes it down"><Switch on={phone.policy.voicemail} disabled={busy !== null} label="Voicemail" onChange={(on) => on ? confirm({ title: "Record voicemail?", text: "Your phone company records and writes down messages from callers who choose to leave one.", yes: "Turn on", run: async () => { await policy({ voicemail: true }, "Voicemail is on"); } }) : void policy({ voicemail: false }, "Voicemail is off")} /></Row>
          <Row title="Understand speech" sub="Callers can talk instead of pressing keys"><Switch on={phone.policy.allowSpeechInput === true} disabled={busy !== null} label="Understand speech" onChange={(on) => on ? confirm({ title: "Let the phone company listen to callers?", text: "It turns what callers say into text so your bot can answer.", yes: "Turn on", run: async () => { await policy({ allowSpeechInput: true }, "Speech is on"); } }) : void policy({ allowSpeechInput: false }, "Speech is off")} /></Row>
          <Row title="Receive sign-in codes" sub="For websites a bot signs in to. Only you see them."><Switch on={phone.policy.allowWebsiteVerification === true} disabled={busy !== null} label="Receive sign-in codes" onChange={(on) => void policy({ allowWebsiteVerification: on }, "Saved")} /></Row>
        </Rows>
        {code && <Note role="status"><div className="n-stack" style={{ gap: 8 }}><span>Call {code.phone_number} and type <strong style={{ fontSize: 17 }}>{code.code}</strong>. Keep it to yourself. It works until {moment(code.expires_at * 1000)}.</span><Button size="small" tone="line" style={{ alignSelf: "flex-start" }} onClick={() => void run("phone-live-end", { confirm: true }, "The code no longer works").then((result) => { if (result) setCode(null); })}>End it</Button></div></Note>}
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void policy({ transferTo: transfer.trim() || null }, "Saved"); }}>
          <Field label="Pass callers to a person at"><span className="n-line" style={{ flexWrap: "nowrap" }}><Input inputMode="tel" placeholder="+1 555 0100" value={transfer} onChange={(event) => setTransfer(event.target.value)} />{transfer.trim() !== (phone.policy.transferTo ?? "") && <Button tone="line" type="submit" busy={busy === "phone-policy"}>Save</Button>}</span></Field>
        </form>
        <Outgoing phone={phone} state={state} tools={tools} />
      </>}
      {phone.status === "configuring" && telnyx && !["pending", "uncertain"].includes(state.telnyx_order?.status ?? "") && (
        <Note><div className="n-stack" style={{ gap: 10 }}>
          {phone.provider_number_id && (state.telnyx_webhook_url ? <><span>In Telnyx, put this address in the messaging profile and the call control application. Choose API version 2.</span><CopyText text={state.telnyx_webhook_url} label="Copy the address" /></> : <span>Naelao's phone address isn't ready yet. Try again later.</span>)}
          <span className="n-line">{phone.provider_number_id && <Button tone="dark" size="small" busy={busy === "phone-telnyx-activate"} disabled={!state.telnyx_webhook_url} onClick={() => void run("phone-telnyx-activate", { confirm: true }, "Your number works")}>Check and turn on</Button>}<Button size="small" onClick={() => ask("Stop this setup?", "Telnyx keeps charging you for the number until you give it up there.", "Stop", "phone-telnyx-cancel", {}, "Setup stopped", true)}>Stop setup</Button></span>
        </div></Note>
      )}
      {!telnyx && ["configuring", "indeterminate", "failed"].includes(phone.status) && (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); ask("Is this number yours?", "Check in Twilio that it exists and belongs to this setup. Don't buy a second one.", "Yes, use it", "phone-reconcile-number", { provider_checked: true, number_sid: checked.trim() }, "Number checked"); }}>
          <Note tone="warn">The setup didn't finish. Look in Twilio. If the number is there, enter its ID here.</Note>
          <Field label="Number ID"><Input placeholder="PN..." value={checked} onChange={(event) => setChecked(event.target.value)} /></Field>
          <Button tone="line" type="submit" disabled={!checked.trim()} style={{ alignSelf: "flex-start" }}>Use this number</Button>
        </form>
      )}
      <More title="Let clients call this number">
        <p className="n-grey">An add-on answers every call and text. End open calls first.</p>
        <PickHandler handlers={state.phone_handler_candidates ?? []} busy={busy === "phone-handler"} onSave={(handler) => ask(`Let ${handler.name} answer?`, "From now on it gets every call and text to this number.", "Use it", "phone-handler", { installation_id: handler.installation_id, handler_sha256: handler.handler_sha256 }, `${handler.name} answers now`)} />
      </More>
      <More title="Phone company and removal">
        {telnyx ? <>
          {phone.status === "active" && phone.capabilities.voice === true && <div className="n-line"><span className="n-row-text">Cost of calls{phone.capabilities.call_cost_webhooks === true ? " is reported" : " isn't reported. Turn on call cost in Telnyx, then check."}</span><Button size="small" tone="line" busy={busy === "phone-telnyx-cost-status"} onClick={() => void run("phone-telnyx-cost-status", {}, "Checked")}>Check</Button></div>}
          {phone.payer === "byo" && phone.status === "active" && (state.telnyx_agentport_shared || ["revoking", "unknown"].includes(state.telnyx_agentport_link_status ?? "")
            ? <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask("Stop sharing texts with AgentPort?", "Bots there can no longer send texts from this number.", "Stop sharing", "phone-agentport-unlink", {}, "No longer shared", true)}>Stop sharing texts with AgentPort</Button>
            : <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask("Share texts with AgentPort?", "This bot can send texts from this number there too. Every text still needs your OK, and Telnyx charges your account.", "Share", "phone-agentport-share", {}, "Shared")}>Share texts with AgentPort</Button>)}
          {["active", "billing_hold", "indeterminate"].includes(phone.status) && <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask(managed ? "Give this number up?" : "Disconnect this number?", managed ? "You can't get the number back, and this month's rent isn't returned. If it is on hold, look at the number in Telnyx first." : "Telnyx keeps charging you for it until you change it there.", managed ? "Give it up" : "Disconnect", "phone-telnyx-detach", phone.status !== "active" ? { provider_checked: true } : {}, "The number is gone from here", true)}>{managed ? "Give up this number" : "Disconnect this number"}</Button>}
          <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask("Remove the saved Telnyx key?", "Your numbers stay in Telnyx.", "Remove", "phone-telnyx-remove", {}, "Key removed", true)}>Remove the saved Telnyx key</Button>
        </> : <>
          <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask("Disconnect this number?", "It stays in your Twilio account and Twilio keeps charging you for it.", "Disconnect", "phone-detach", {}, "The number is disconnected", true)}>Disconnect, keep it in Twilio</Button>
          <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => ask("Give this number up for good?", "You can't get it back. You may lose accounts that use it to sign in.", "Give it up", "phone-release", {}, "The number is given up", true)}>Give up this number</Button>
        </>}
      </More>
    </>
  );
}

type Page = { data: PhoneAction[]; next_cursor: string | null };
function useHistory(call: Call, action: string, deps: React.DependencyList) {
  const { data, reload, setData } = useLoad(() => call<Page>(action), [call, action, ...deps]);
  const more = async () => { if (!data?.next_cursor) return; const page = await call<Page>(action, { before: data.next_cursor }); setData({ data: [...data.data, ...page.data], next_cursor: page.next_cursor }); };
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
    const go = () => run(telnyx ? "phone-telnyx-approve" : "phone-approve", { id: item.id, ...(telnyx ? { confirm: true } : {}), ...(managed ? { confirmed_price_version: item.managed_price_version, confirmed_max_charge_credits: item.managed_reserved_credits } : {}) }, "Approved. Press Send when you're ready.");
    if (managed && item.managed_reserved_credits != null) confirm({ title: `Approve for up to ${credits(item.managed_reserved_credits)}?`, yes: "Approve", run: async () => { await go(); } }); else void go();
  };
  const send = (item: PhoneAction) => confirm({ title: item.kind === "call" ? `Call ${item.recipient}?` : `Text ${item.recipient}?`, text: "It goes out right away and can't be taken back.", yes: item.kind === "call" ? "Call now" : "Send", run: async () => { await call(telnyx ? "phone-telnyx-send" : "phone-send", { id: item.id, ...(telnyx ? { confirm: true } : {}) }, true); await out.reload(); say(t("t.sent")); } });
  const cost = async (item: PhoneAction) => { const result = await run(telnyx ? "phone-telnyx-cost" : "phone-twilio-cost", { id: item.id, confirm: true }, ""); if (result) say(result.status === "observed" ? t("t.cost", { amount: String(result.amount), currency: String(result.currency) }) : t("t.costUnknown")); };
  const stuck = out.rows.some((item) => ["sending", "indeterminate"].includes(item.status));
  return (
    <>
      <More title="Send a text or make a call">
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("phone-draft", { ...form }, "Draft saved. It waits for your OK below.").then((result) => { if (result) setForm({ ...form, to: "", text: "", dtmf: "" }); }); }}>
          {!telnyx && <Segment label="Text or call" value={form.kind} onChange={(kind) => setForm({ ...form, kind })} options={[{ value: "sms", label: "Text" }, { value: "call", label: "Call" }]} />}
          <Field label="To"><Input inputMode="tel" placeholder="+1 555 0100" value={form.to} onChange={(event) => setForm({ ...form, to: event.target.value })} /></Field>
          <Field label={form.kind === "call" ? "What it says" : "Message"}><TextArea rows={2} value={form.text} onChange={(event) => setForm({ ...form, text: event.target.value })} /></Field>
          {form.kind === "call" && <Field label="Keys to press first (optional)" hint="w waits a moment, for example 123w4#"><Input value={form.dtmf} onChange={(event) => setForm({ ...form, dtmf: event.target.value })} /></Field>}
          <Button tone="line" type="submit" busy={busy === "phone-draft:"} disabled={!state.enabled || !form.to.trim() || !form.text.trim()} style={{ alignSelf: "flex-start" }}>Save draft</Button>
        </form>
      </More>
      {out.rows.length > 0 && <Rows label="Going out">{out.rows.map((item) => (
        <Row key={item.id} title={`${item.kind === "call" ? "Call to" : "Text to"} ${item.recipient ?? "unknown"}`} sub={`${ACTION[item.status] ?? words(item.status)}${item.managed_charge_credits != null ? `, ${credits(item.managed_charge_credits)}` : ""}`}>
          {item.status === "draft" && <Button tone="line" disabled={busy !== null} onClick={() => approve(item)}>Approve</Button>}
          {item.status === "approved" && <Button tone="dark" disabled={busy !== null} onClick={() => send(item)}>Send</Button>}
          {item.status === "sent" && (!telnyx || item.kind === "sms") && <Button size="small" disabled={busy !== null} onClick={() => void cost(item)}>What it cost</Button>}
          {["sending", "indeterminate"].includes(item.status) && <><Button size="small" disabled={!receipt.trim() || busy !== null} onClick={() => void run(telnyx ? "phone-telnyx-reconcile" : "phone-reconcile", { id: item.id, confirm: true, provider_checked: true, outcome: "sent", provider_sid: receipt.trim() }, "Marked as sent")}>It went out</Button>{!telnyx && <Button size="small" disabled={busy !== null} onClick={() => confirm({ title: "Did it really not go out?", text: "Look in Twilio first. After this you can approve it again.", yes: "It didn't go out", run: async () => { await run("phone-reconcile", { id: item.id, provider_checked: true, outcome: "not_sent" }, "Marked as not sent"); } })}>It didn't</Button>}</>}
        </Row>
      ))}</Rows>}
      {stuck && <Field label="ID of the call or text" hint="Look it up at your phone company, then press It went out."><Input placeholder={telnyx ? "Telnyx message ID" : "CA... or SM..."} value={receipt} onChange={(event) => setReceipt(event.target.value)} /></Field>}
      {out.hasMore && <Button size="small" onClick={() => void act("more-out", out.more)}>Show older</Button>}
      {inn.rows.length > 0 && <Rows label="Came in">{inn.rows.map((item) => (
        <React.Fragment key={item.id}><Row title={`${words(item.kind)} from ${item.sender ?? "unknown"}`} sub={words(item.status)} onOpen={() => body?.id === item.id ? setBody(null) : void act("read", async () => { const result = await call<{ body: unknown }>("phone-event", { id: item.id }, true); setBody({ id: item.id, text: plainBody(result.body) }); })} />{body?.id === item.id && <pre className="n-pre" style={{ marginBottom: 10 }}>{body.text}</pre>}</React.Fragment>
      ))}</Rows>}
      {inn.hasMore && <Button size="small" onClick={() => void act("more-in", inn.more)}>Show older</Button>}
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
  if (handlers.length === 0) return <p className="n-small n-grey">No add-on that answers phones is installed. A bot's channels have a place to add one, under Add-ons.</p>;
  return <div className="n-line" style={{ flexWrap: "nowrap" }}><Select aria-label="Who answers" value={picked ? id : ""} onChange={(event) => setId(event.target.value)}><option value="">Choose who answers</option>{handlers.map((item) => <option key={item.installation_id} value={item.installation_id}>{item.name} {item.version}</option>)}</Select><Button tone="line" busy={busy} disabled={!picked} onClick={() => picked && onSave(picked)}>Use it</Button></div>;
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
      <Rows label="For clients"><Row title={line.phone_number ?? "Client number"} sub={note.text}><Button onClick={() => ask("Take this number out?", "It goes back to how your phone company had it before.", "Take it out", "phone-detach", { binding_id: line.id }, "The number is out", true)}>Remove</Button></Row></Rows>
      <PickHandler handlers={handlers} current={line.installation_id} busy={tools.busy === "phone-handler"} onSave={(handler) => ask(`Let ${handler.name} answer?`, "It gets every call and text to this number.", "Use it", "phone-handler", { binding_id: line.id, installation_id: handler.installation_id, handler_sha256: handler.handler_sha256 }, `${handler.name} answers now`)} />
      {telnyx && line.policy && <>
        <Row title="Talk with callers" sub={state.telnyx_extension_voice_limits?.streaming_enabled ? "Each caller has to agree first" : "Not available yet. Callers press keys for now."}><Switch on={line.policy.allowTelnyxExtensionVoice === true} disabled={tools.busy !== null} label="Talk with callers" onChange={(on) => on ? confirm({ title: "Let callers talk?", text: `Every caller has to agree first. ${ceiling == null ? "No spending limit is set yet, so it stays off until there is one." : `Listening and speaking costs up to about ${dollars(ceiling * 100)} a call, plus what Telnyx charges.`}`, yes: "Turn on", run: async () => { await policy({ allowTelnyxExtensionVoice: true }, "Saved"); } }) : void policy({ allowTelnyxExtensionVoice: false }, "Saved")} /></Row>
        <Field label="Voice for new calls"><Select value={line.policy.extensionVoiceProfileId ?? "economy-eve"} onChange={(event) => void policy({ extensionVoiceProfileId: event.target.value }, "Saved for new calls")}>{VOICES.map((voice) => <option key={voice.id} value={voice.id}>{voice.name.replace(" · ", ", ")}</option>)}</Select></Field>
      </>}
      {note.ready && <More title="Try a call">
        <Segment<Trial> label="What the caller does" value={trial} onChange={(next) => { setTrial(next); setInput(""); setSaid(""); }} options={[{ value: "call.received", label: "Calls" }, { value: "call.digits", label: "Presses keys" }, { value: speech, label: "Talks" }]} />
        {trial !== "call.received" && <Input aria-label="What the caller does" placeholder={trial === "call.digits" ? "1" : "I need a clean on Friday"} inputMode={trial === "call.digits" ? "numeric" : "text"} maxLength={trial === "call.digits" ? 8 : 2000} value={input} onChange={(event) => setInput(event.target.value)} />}
        <Button tone="line" style={{ alignSelf: "flex-start" }} busy={tools.busy === "phone-handler-test"} disabled={!ready} onClick={() => void run("phone-handler-test", { binding_id: line.id, event_type: trial, ...(trial === "call.digits" ? { digits: input } : trial === "call.received" ? {} : { input }) }).then((result) => { if (result) setSaid(testWords(result)); })}>Try it</Button>
        {said && <pre className="n-pre">{said}</pre>}
        <p className="n-small n-grey">Nobody is called.</p>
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
  const buy = (title: string, action: string, args: Record<string, unknown>) => confirm({ title, text: "This buys the number on your own account at the phone company. Calls, texts and taxes come on top.", yes: "Buy it", run: async () => { await call(action, { ...args, confirm: true }, true); await reload(); say(t("t.numberComing")); } });
  const twilioPrice = () => act("price", async () => { const quote = await call<{ quote_id: string; monthly_cost_minor: number }>("phone-quote", { country: form.country, phone_number: form.number.trim() }, true); buy(`Buy ${form.number.trim()} for ${dollars(quote.monthly_cost_minor)} a month?`, "phone-purchase", { quote_id: quote.quote_id, confirm_monthly_cost_minor: quote.monthly_cost_minor }); });
  const telnyxPrice = (item: Found) => act(item.phone_number, async () => { const quote = await call<{ quote_id: string; phone_number: string; upfront_cost_minor: number; monthly_cost_minor: number; currency: string }>("phone-telnyx-quote", { country: item.country_code, phone_number: item.phone_number }, true); buy(`Buy ${quote.phone_number} for ${dollars(quote.upfront_cost_minor, quote.currency)} now and ${dollars(quote.monthly_cost_minor, quote.currency)} a month?`, "phone-telnyx-order", { quote_id: quote.quote_id, confirm_upfront_cost_minor: quote.upfront_cost_minor, confirm_monthly_cost_minor: quote.monthly_cost_minor }); });
  if (!canManage) return <Empty title="No phone number yet">An owner or admin can connect one.</Empty>;
  const rates = state.managed_rates, version = state.managed_price_version;
  return (
    <div className="n-stack">
      {state.telnyx_order && ["uncertain", "pending"].includes(state.telnyx_order.status) && <Note tone="warn"><span className="n-line">Your order for {state.telnyx_order.phone_number} isn't finished.<Button size="small" tone="line" busy={busy === "phone-telnyx-order-reconcile"} onClick={() => void run("phone-telnyx-order-reconcile", { operation_id: state.telnyx_order!.operation_id }, "Checked")}>Check again</Button></span></Note>}
      {state.telnyx_release && ["submitting", "uncertain"].includes(state.telnyx_release.status) && <Note>{state.telnyx_release.phone_number} is being given up. Naelao checks again {state.telnyx_release.next_reconcile_at ? moment(state.telnyx_release.next_reconcile_at) : "soon"}.</Note>}
      <p className="n-lead">Use a number from your own Twilio or Telnyx account. They charge you for it.</p>
      <Segment label="Phone company" value={company} onChange={setCompany} options={[{ value: "twilio", label: "Twilio" }, { value: "telnyx", label: "Telnyx" }]} />
      {company === "twilio" ? <>
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("phone-credentials", { account_sid: form.account.trim(), auth_token: form.token }, "Account saved").then((result) => { if (result) set({ token: "" }); }); }}>
          {text("account", "Account SID", { placeholder: "AC..." })}{text("token", "Auth token", { type: "password", autoComplete: "new-password" })}
          <Button tone="line" type="submit" busy={busy === "phone-credentials"} disabled={!form.account.trim() || !form.token} style={{ alignSelf: "flex-start" }}>Save account</Button>
        </form>
        <More title="I already have a number">{text("sid", "Number ID", { placeholder: "PN..." })}<Button tone="line" disabled={!form.sid.trim()} style={{ alignSelf: "flex-start" }} onClick={() => ask("Use this number here?", "Calls and texts to it come to your bot instead of where they go now. Twilio keeps charging you for it.", "Use it", "phone-import", { number_sid: form.sid.trim() }, "Your number works")}>Use this number</Button></More>
        <More title="Buy a number">{text("country", "Country", { maxLength: 2 })}{text("number", "Number you want", { inputMode: "tel", placeholder: "+1 555 0100" })}<Button tone="line" busy={busy === "price"} disabled={!form.number.trim()} style={{ alignSelf: "flex-start" }} onClick={() => void twilioPrice()}>See the price</Button></More>
      </> : <>
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("phone-telnyx-configure", { api_key: form.key, public_key: form.publicKey.trim(), number_id: form.numberId.trim() }, "Account checked").then((result) => { if (result) set({ key: "" }); }); }}>
          {text("key", "API key", { type: "password", autoComplete: "new-password" })}{text("publicKey", "Webhook public key")}{text("numberId", "Number ID", { inputMode: "numeric" })}
          <div className="n-line"><Button tone="line" type="submit" busy={busy === "phone-telnyx-configure"} disabled={!form.key || !form.publicKey.trim() || !form.numberId.trim()}>Save account</Button><Button busy={busy === "phone-telnyx-status"} onClick={() => void run("phone-telnyx-status").then((result) => result && say(result.configured ? t("t.numberReady", { number: String(result.phone_number) }) : t("t.noTelnyx")))}>Check it</Button><Button onClick={() => ask("Use this number for your bot?", "Calls and texts start after the last check.", "Use it", "phone-telnyx-stage", {}, "One more step: check and turn on")}>Use this number</Button></div>
        </form>
        <More title="Buy a number">
          <div className="n-grid">{text("country", "Country", { maxLength: 2 })}<Field label="Kind"><Select value={form.type} onChange={(event) => set({ type: event.target.value })}><option value="">Any</option><option value="local">Local</option><option value="toll_free">Free to call</option><option value="mobile">Mobile</option><option value="national">National</option><option value="shared_cost">Shared cost</option></Select></Field></div>
          <Button tone="line" busy={busy === "search"} style={{ alignSelf: "flex-start" }} onClick={() => void act("search", async () => setFound((await call<{ numbers?: Found[] }>("phone-telnyx-search", { country: form.country.toUpperCase(), ...(form.type ? { number_type: form.type } : {}) }, true)).numbers ?? []))}>Find numbers</Button>
          {found && (found.length === 0 ? <p className="n-grey">No numbers found. Try another country or kind.</p> : <Rows>{found.map((item) => <Row key={item.phone_number} title={item.phone_number} sub={`${item.locality ?? item.region ?? item.country_code}, ${dollars(item.monthly_cost_minor, item.currency)} a month, ${dollars(item.upfront_cost_minor, item.currency)} once`}><Button tone="line" size="small" busy={busy === item.phone_number} onClick={() => void telnyxPrice(item)}>Buy</Button></Row>)}</Rows>)}
        </More>
        {state.managed_available && rates && version && <More title="A number Naelao pays for"><p className="n-grey">{credits(rates.rental_credits_per_month)} a month, {credits(rates.sms_credits_per_segment)} for each part of a text and {credits(rates.call_credits_per_minute)} a minute for calls.</p><Button tone="line" disabled={!form.numberId.trim()} style={{ alignSelf: "flex-start" }} onClick={() => ask("Use this number at these prices?", `${credits(rates.rental_credits_per_month)} a month, plus texts and calls. Later price changes don't touch this number.`, "Use it", "phone-telnyx-managed-stage", { number_id: form.numberId.trim(), confirmed_price_version: version, confirmed_rental_credits_per_month: rates.rental_credits_per_month, confirmed_sms_credits_per_segment: rates.sms_credits_per_segment, confirmed_call_credits_per_minute: rates.call_credits_per_minute }, "One more step: check and turn on")}>Use the number ID above</Button></More>}
      </>}
    </div>
  );
}
