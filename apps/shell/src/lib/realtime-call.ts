/** The app's side of a speech-to-speech call (spec Part 31): microphone up, speech down, and an
 * honest report of how much of each reply was really heard. */
import type { VoiceStatus } from "agents/voice/client";

const RATE = 24_000;
/** Failures of the live voice itself. Anything else (credits, access, settings) would stop a basic call too. */
const NO_LIVE_VOICE = /^(voice_provider_refused|voice_key_unavailable|voice_language_unsupported|voice_call_failed|provider_lost)/;
/** How long the server keeps a dropped call open. */
const RETURN_MS = 30_000;

type Clock = { readonly currentTime: number };
type Source = { stop(): void };

/** Which parts of which reply have played. No audio APIs, so it is testable on its own. */
export class PlaybackTracker {
  private items = new Map<string, { start: number; end: number; complete: boolean; sources: Source[] }>();
  private next = 0;
  constructor(private clock: Clock, private report: (itemId: string, ms: number) => void) {}
  /** Returns the time this piece should start. */
  add(itemId: string, seconds: number, source: Source): number {
    const at = Math.max(this.clock.currentTime, this.next);
    const item = this.items.get(itemId) ?? { start: at, end: at, complete: false, sources: [] };
    item.end = at + seconds;
    item.sources.push(source);
    this.items.set(itemId, item);
    this.next = item.end;
    return at;
  }
  /** The server sent everything for this reply. */
  complete(itemId: string): void {
    const item = this.items.get(itemId);
    if (item) item.complete = true;
  }
  get playing(): boolean { return this.next > this.clock.currentTime; }
  flush(): void {
    for (const [id, item] of this.items) {
      if (!item.complete || item.end > this.clock.currentTime) continue;
      this.items.delete(id);
      this.report(id, Math.round((item.end - item.start) * 1000));
    }
  }
  /** The caller spoke over it: stop, and say where each unfinished reply was cut. */
  interrupt(): void {
    const now = this.clock.currentTime;
    for (const [id, item] of this.items) {
      for (const source of item.sources) { try { source.stop(); } catch { /* finished */ } }
      this.report(id, Math.round(Math.max(0, Math.min(now, item.end) - item.start) * 1000));
    }
    this.items.clear();
    this.next = now;
  }
}

export const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
export const fromPcm16 = (data: string): Float32Array<ArrayBuffer> => {
  const binary = atob(data);
  const samples = new Float32Array(binary.length >> 1);
  for (let index = 0; index < samples.length; index++) {
    const value = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8);
    samples[index] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
  }
  return samples;
};

/** Sends 40 ms pieces of 16-bit audio from the microphone. */
const WORKLET = `registerProcessor("pcm16", class extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Int16Array(960); this.used = 0; }
  process(inputs) {
    for (const sample of inputs[0]?.[0] ?? []) {
      this.buffer[this.used++] = Math.max(-1, Math.min(1, sample)) * 32767;
      if (this.used === this.buffer.length) { this.port.postMessage(this.buffer.slice().buffer); this.used = 0; }
    }
    return true;
  }
});`;

export class RealtimeCallClient {
  private socket: WebSocket | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private tracker: PlaybackTracker | null = null;
  private timer: number | undefined;
  private ended = false;
  private droppedAt?: number;
  private live = false;
  private refusals = 0;
  private status: VoiceStatus = "idle";

  constructor(private options: {
    url(again: boolean): Promise<string>;
    onStatus(status: VoiceStatus): void;
    onLine(role: "user" | "assistant", text: string): void;
    onError(reason?: string): void;
    /** Live voice cannot be used: the caller of this class starts an ordinary call instead. */
    onUnavailable(): void;
  }) {}

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    const context = this.context = new AudioContext({ sampleRate: RATE });
    const module = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try { await context.audioWorklet.addModule(module); } finally { URL.revokeObjectURL(module); }
    if (this.ended) return this.release();
    const capture = new AudioWorkletNode(context, "pcm16");
    capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => this.send({ type: "audio", data: toBase64(new Uint8Array(event.data)) });
    context.createMediaStreamSource(this.stream).connect(capture);
    this.tracker = new PlaybackTracker(context, (item_id, ms) => this.send({ type: "played", item_id, ms }));
    this.timer = window.setInterval(() => {
      this.tracker?.flush();
      if (this.status === "speaking" && !this.tracker?.playing) this.show("listening");
    }, 100);
    await this.connect(false);
  }

  private async connect(again: boolean): Promise<void> {
    const socket = new WebSocket(await this.options.url(again));
    if (this.ended) { socket.close(); return; }
    this.socket = socket;
    socket.onmessage = (event) => this.receive(String(event.data));
    socket.onclose = () => { if (this.socket === socket) this.lost(); };
  }

  private lost(): void {
    this.socket = null;
    if (this.ended) return;
    if (!this.live && (this.refusals += 1) >= 2) return this.giveUp();
    this.droppedAt ??= Date.now();
    this.tracker?.interrupt();
    this.show("idle");
    if (Date.now() - this.droppedAt >= RETURN_MS) return this.fail();
    window.setTimeout(() => { if (!this.ended) void this.connect(true).catch(() => this.lost()); }, 2_000);
  }

  private receive(raw: string): void {
    let event: { type?: string; data?: string; item_id?: string; role?: "user" | "assistant"; text?: string; reason?: string };
    try { event = JSON.parse(raw); } catch { return; }
    if (event.type === "ready") { this.live = true; delete this.droppedAt; this.show("listening"); }
    else if (event.type === "audio" && event.data && event.item_id) this.play(event.item_id, event.data);
    else if (event.type === "spoken" && event.item_id) this.tracker?.complete(event.item_id);
    else if (event.type === "clear") { this.tracker?.interrupt(); this.show("listening"); }
    else if (event.type === "line" && event.role && event.text) this.options.onLine(event.role, event.text);
    else if (event.type === "ended" && NO_LIVE_VOICE.test(event.reason ?? "")) {
      // One more try for a call that never connected; a call that was lost has already had its retry.
      if (this.live || (this.refusals += 1) >= 2) return this.giveUp();
      const socket = this.socket;
      this.socket = null;
      socket?.close(1000);
      void this.connect(true).catch(() => this.lost());
    }
    else if (event.type === "ended") {
      this.ended = true;
      if (!["done", "hangup", "silence", "time_limit"].includes(event.reason ?? "")) this.options.onError(event.reason);
      // Let a goodbye finish before the speaker closes.
      const wait = window.setInterval(() => { if (!this.tracker?.playing) { window.clearInterval(wait); this.release(); this.show("idle"); } }, 200);
    }
  }

  private play(itemId: string, data: string): void {
    const context = this.context;
    if (!context || !this.tracker) return;
    const samples = fromPcm16(data);
    if (!samples.length) return;
    const buffer = context.createBuffer(1, samples.length, RATE);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(this.tracker.add(itemId, buffer.duration, source));
    this.show("speaking");
  }

  typed(text: string): void { this.send({ type: "typed", text }); }

  end(): void {
    if (this.ended) return;
    this.tracker?.interrupt();
    this.send({ type: "end" });
    this.ended = true;
    this.release();
  }

  private giveUp(): void {
    this.tracker?.interrupt();
    this.ended = true;
    this.release();
    this.options.onUnavailable();
  }

  private fail(): void {
    this.ended = true;
    this.release();
    this.options.onError();
  }

  private send(message: Record<string, unknown>): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private show(status: VoiceStatus): void {
    if (this.status !== status) { this.status = status; this.options.onStatus(status); }
  }

  private release(): void {
    window.clearInterval(this.timer);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000);
  }
}
