import { describe, expect, it } from "vitest";
import { RealtimeCall, replyCost, SILENCE_END_MS, type CallDeps, type Job } from "./call.js";

/** A fake voice server: what the model would send is fed in, what we send it is recorded. */
function harness(overrides: Partial<CallDeps> = {}, saved: Job[] = []) {
  const sent: any[] = [], heard: any[] = [], lines: Array<[string, string]> = [];
  const started: Array<{ key: string; task: string; another: boolean }> = [];
  const results = new Map<string, { status: Job["status"]; answer?: string }>();
  let jobs = saved, time = 1_000;
  const call = new RealtimeCall({
    callId: "c1",
    upstream: (event) => sent.push(event),
    client: (event) => heard.push(event),
    jobs: {
      start: async (key, task, another) => { started.push({ key, task, another }); return `run-${started.length}`; },
      status: async (id) => results.get(id) ?? { status: "running" },
    },
    store: { load: async () => structuredClone(jobs), save: async (next) => { jobs = structuredClone(next); } },
    saveLine: async (role, text) => { lines.push([role, text]); },
    transcribe: async (chunks) => chunks.join(" "),
    spend: async () => true,
    now: () => time,
    sleep: async (ms) => { time += ms; },
    ...overrides,
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const lookUp = async (callId: string) => {
    await call.provider({ type: "response.created" });
    await call.provider({ type: "response.function_call_arguments.done", name: "look_up", call_id: callId, arguments: JSON.stringify({ question: "next meeting" }) });
    await call.provider({ type: "response.done", response: {} });
  };
  const delegate = async (callId: string, task = "find the invoice") => {
    await call.provider({ type: "response.created" });
    await call.provider({ type: "response.function_call_arguments.done", name: "delegate", call_id: callId, arguments: JSON.stringify({ task }) });
    await call.provider({ type: "response.done", response: {} });
    await settle();
    // The reply that follows the tool result.
    await call.provider({ type: "response.done", response: {} });
  };
  /** One second of speech with its transcript; `heardMs` is what the app played. */
  const say = async (item: string, text: string, heardMs?: number) => {
    await call.provider({ type: "response.created" });
    await call.provider({ type: "response.output_audio.delta", item_id: item, delta: "A".repeat(64_000) });
    await call.provider({ type: "response.output_audio_transcript.done", item_id: item, transcript: text });
    await call.provider({ type: "response.done", response: {} });
    if (heardMs !== undefined) await call.played(item, heardMs);
  };
  const told = () => sent.filter((event) => event.item?.role === "system" && /finished|failed|waiting for the owner/.test(event.item.content[0].text)).length;
  return { call, lookUp, settle, sent, heard, lines, started, results, delegate, say, told, jobs: () => jobs, later: (ms: number) => { time += ms; } };
}
const setup = { botName: "Nae", language: "auto", voice: "marin", history: "" };

describe("realtime call", () => {
  it("offers only look_up, delegate, task_status and end_call", async () => {
    const h = harness();
    await h.call.start(setup);
    expect(h.sent[0].session.tools.map((tool: any) => tool.name)).toEqual(["look_up", "delegate", "task_status", "end_call"]);
  });

  it("answers a quick lookup in the call, through an ordinary job, and only once", async () => {
    const h = harness();
    await h.call.start(setup);
    h.results.set("run-1", { status: "done", answer: "At three." });
    await h.lookUp("a");
    await h.settle();
    expect(h.started[0]!.task).toContain("reading only");
    const output = h.sent.find((event) => event.item?.type === "function_call_output");
    expect(JSON.parse(output.item.output)).toMatchObject({ result: "At three.", status: "done" });
    expect(h.sent.at(-1)).toEqual({ type: "response.create" });
    await h.say("i1", "It is at three.", 2_000);
    await h.call.tick();
    expect(h.jobs()[0]!.told).toBe(true);
    expect(h.told()).toBe(0);
  });

  it("carries a slow lookup on as a task and announces it later", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.lookUp("a");
    await h.settle();
    const output = h.sent.find((event) => event.item?.type === "function_call_output");
    expect(JSON.parse(output.item.output).status).toBe("started");
    await h.call.provider({ type: "response.done", response: {} });
    h.results.set("run-1", { status: "done", answer: "At three." });
    await h.call.tick();
    expect(h.told()).toBe(1);
  });

  it("still plays the goodbye after the model has asked to hang up", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.call.provider({ type: "response.function_call_arguments.done", name: "end_call", call_id: "c1", arguments: "{}" });
    await h.call.provider({ type: "response.done", response: {} });
    await h.settle();
    await h.call.provider({ type: "response.output_audio.delta", item_id: "bye", delta: "AAAA" });
    expect(h.sent.concat(h.heard)).toContainEqual({ type: "audio", item_id: "bye", data: "AAAA" });
  });

  it("saves the owner's words, even a sentence cut off by hanging up", async () => {
    const h = harness();
    await h.call.start(setup);
    h.call.audio("lead");
    await h.call.provider({ type: "input_audio_buffer.speech_started", item_id: "u1" });
    h.call.audio("one");
    await h.call.provider({ type: "input_audio_buffer.speech_stopped", item_id: "u1" });
    await h.settle();
    await h.call.provider({ type: "input_audio_buffer.speech_started", item_id: "u2" });
    h.call.audio("two");
    await h.call.hangup();
    expect(h.lines).toEqual([["user", "lead one"], ["user", "two"]]);
  });

  it("keeps what was heard of a reply when the owner hangs up on it", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.call.provider({ type: "response.output_audio.delta", item_id: "i1", delta: "A".repeat(128_000) });
    await h.call.provider({ type: "response.output_audio_transcript.done", item_id: "i1", transcript: "one two three four" });
    // The app reports the cut and hangs up in the same breath.
    const heard = h.call.played("i1", 1_000);
    await Promise.all([heard, h.call.hangup()]);
    expect(h.lines).toEqual([["assistant", expect.stringContaining("one")]]);
    expect(h.call.state).toBe("ended");
  });

  it("starts a job at once, once per tool call, and runs at most two", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.delegate("a"); await h.delegate("a"); await h.delegate("b", "second"); await h.delegate("c", "third");
    expect(h.started.map((job) => [job.key, job.another])).toEqual([["voice:c1:a", false], ["voice:c1:b", true]]);
    expect(h.sent.filter((event) => event.type === "response.create")).toHaveLength(4);
  });

  it("says a finished result once, at a pause, and counts it told only when heard whole", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.delegate("a");
    h.results.set("run-1", { status: "done", answer: "It is £40." });
    await h.call.provider({ type: "input_audio_buffer.speech_started" });
    await h.call.tick();
    expect(h.told()).toBe(0);
    await h.call.provider({ type: "input_audio_buffer.speech_stopped" });
    await h.call.tick();
    expect(h.told()).toBe(1);
    await h.say("i1", "The invoice is forty pounds.", 2_000);
    expect(h.jobs()[0]!.told).toBe(true);
    await h.call.tick();
    expect(h.told()).toBe(1);
    // The call writes only what was said, never the job's written answer.
    expect(h.lines).toEqual([["assistant", "The invoice is forty pounds."]]);
  });

  it("keeps only what was heard of an interrupted line", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.say("i1", "0123456789", 500);
    expect(h.lines).toEqual([["assistant", "01234…"]]);
    expect(h.sent).toContainEqual({ type: "conversation.item.truncate", item_id: "i1", content_index: 0, audio_end_ms: 500 });
  });

  it("speaks nothing after hang-up, and the next call still knows the untold result", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.delegate("a");
    await h.call.end("hangup");
    h.results.set("run-1", { status: "done", answer: "done" });
    const before = h.sent.length;
    await h.call.tick();
    await h.call.provider({ type: "response.output_audio.delta", item_id: "x", delta: "AAAA" });
    expect(h.sent).toHaveLength(before);
    expect(h.heard.filter((event) => event.type === "audio")).toHaveLength(0);
    const next = harness({}, h.jobs());
    next.results.set("run-1", { status: "done", answer: "done" });
    await next.call.start(setup);
    await next.call.tick();
    expect(next.told()).toBe(1);
  });

  it("does not answer a typed message", async () => {
    const h = harness();
    await h.call.start(setup);
    h.call.typed("what is 2+2");
    expect(h.sent.filter((event) => event.type === "response.create")).toHaveLength(0);
  });

  it("tells a waiting approval and offers no way to approve", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.delegate("a", "send the email");
    h.results.set("run-1", { status: "waiting" });
    await h.call.tick();
    expect(h.told()).toBe(1);
    expect(h.sent[0].session.tools.some((tool: any) => /approve|send|pay|delete/.test(tool.name))).toBe(false);
  });

  it("replaces old items with a text summary after three minutes", async () => {
    const h = harness();
    await h.call.start(setup);
    await h.call.provider({ type: "input_audio_buffer.speech_started", item_id: "u1" });
    h.call.audio("my name is Tari");
    await h.call.provider({ type: "input_audio_buffer.speech_stopped", item_id: "u1" });
    await h.settle();
    h.later(3 * 60_000);
    await h.call.tick();
    expect(h.sent).toContainEqual({ type: "conversation.item.delete", item_id: "u1" });
    expect(h.sent.at(-1).item.content[0].text).toContain("my name is Tari");
  });

  it("ends when it may not spend, and after ten silent minutes", async () => {
    const broke = harness({ spend: async () => false });
    await broke.call.start(setup);
    await broke.call.provider({ type: "response.done", response: {} });
    expect(broke.call.endReason).toBe("credits");
    const quiet = harness();
    await quiet.call.start(setup);
    quiet.later(SILENCE_END_MS);
    await quiet.call.tick();
    expect(quiet.call.endReason).toBe("silence");
  });

  it("prices cached audio at the cached rate", () => {
    expect(replyCost({ input_token_details: { audio_tokens: 1_000_000, cached_tokens_details: { audio_tokens: 1_000_000 } } }).costUsd).toBeCloseTo(0.3);
    expect(replyCost({ output_token_details: { audio_tokens: 1_000_000 } }).costUsd).toBeCloseTo(20);
  });
});
