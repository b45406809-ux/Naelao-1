import { describe, expect, it, vi } from "vitest";
import { MAX_VOICE_FRAME_BYTES, MAX_VOICE_TRANSCRIPT_TURNS, MAX_VOICE_TURN_CHARS, VoiceSession, VOICE_LLM_MODEL } from "./voice-pipeline.js";
import { DEFAULT_MEDIA_MODELS } from "../shared/media-models.js";
import { confirmVoiceAppointment, VOICE_AGENT_MANIFEST } from "../script-engine/prebuilt/voice-desk.js";

describe("voice runtime", () => {
  const speech = (text: string) => ({
    models: DEFAULT_MEDIA_MODELS,
    transcribe: vi.fn(async (..._args: unknown[]) => text),
    synthesize: vi.fn(async (..._args: unknown[]) => new Uint8Array([1, 2, 3]).buffer),
    describeImage: vi.fn(), embed: vi.fn(),
  });
  const llmFetch = (reply: string) => vi.fn(async (..._args: unknown[]) => Response.json({ choices: [{ message: { content: reply } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })) as unknown as typeof fetch;

  it("transcribes, generates a short turn on OpenRouter GLM, and sends TTS audio (no Workers AI)", async () => {
    const ai = speech("Can I book tomorrow?");
    const fetcher = llmFetch("Certainly. What time works?");
    const transport = { sendAudio: vi.fn(async () => {}), stopAudio: vi.fn(async () => {}) };
    const session = new VoiceSession("call-1", "+15551234567", ai, transport, {
      greeting: "Welcome", businessHours: {}, voiceModel: "tts", timezone: "UTC",
    }, { apiKey: "k", fetcher });
    await session.receiveAudio(new Uint8Array([4, 5]).buffer);
    expect(ai.transcribe).toHaveBeenCalledOnce();
    // Without light thinking, 6 of 8 live replies came back empty at this limit.
    expect(JSON.parse(((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit).body as string)).toMatchObject({ model: "z-ai/glm-5.3-flash", max_tokens: 120, reasoning: { effort: "low" } });
    expect(VOICE_LLM_MODEL).toBe("openrouter/z-ai/glm-5.3-flash");
    expect(ai.synthesize).toHaveBeenCalledWith("Certainly. What time works?", expect.anything());
    expect(transport.sendAudio).toHaveBeenCalledOnce();
    expect(session.getTranscript().map((t) => t.role)).toEqual(["caller", "assistant"]);
  });

  it("fails the turn with openrouter_key_missing when no key is available", async () => {
    const ai = speech("hello");
    const session = new VoiceSession("call-k", "+15551234567", ai, { sendAudio: vi.fn(), stopAudio: vi.fn() }, {
      greeting: "Welcome", businessHours: {}, voiceModel: "tts", timezone: "UTC",
    });
    await expect(session.receiveAudio(new Uint8Array([4]).buffer)).rejects.toThrow("openrouter_key_missing");
    expect(ai.synthesize).not.toHaveBeenCalled();
  });

  it("acquires the exact 15-second slot hold before booking", async () => {
    const order: string[] = [];
    const ctx = {
      connectors: { use: () => ({ get_availability: vi.fn(), book: vi.fn(async () => { order.push("book"); return { id: "booking-1" }; }) }) },
      concurrency: {
        acquireSlotHold: vi.fn(async (input: { ttlMs: number }) => { order.push(`hold:${input.ttlMs}`); return { success: true }; }),
        confirmSlotBooking: vi.fn(async () => { order.push("confirm"); return { success: true }; }),
        releaseSlotHold: vi.fn(async () => ({})),
      },
    };
    const result = await confirmVoiceAppointment(ctx, { callSid: "call-1", start: "2027-01-01T10:00:00Z", end: "2027-01-01T10:30:00Z", clientDetails: {}, patientConsented: true });
    expect(result.confirmed).toBe(true);
    expect(order).toEqual(["hold:15000", "book", "confirm"]);
    expect(VOICE_AGENT_MANIFEST).toMatchObject({ executionCeiling: 2, enabledTools: ["primary_calendar", "faq_search"] });
  });

  it("never holds or books without patient consent", async () => {
    const hold = vi.fn();
    const book = vi.fn();
    const result = await confirmVoiceAppointment({
      connectors: { use: () => ({ get_availability: vi.fn(), book }) },
      concurrency: { acquireSlotHold: hold, confirmSlotBooking: vi.fn(), releaseSlotHold: vi.fn() },
    }, { callSid: "call-2", start: "2027-01-01T10:00:00Z", end: "2027-01-01T10:30:00Z", clientDetails: {}, patientConsented: false });
    expect(result.reason).toBe("PATIENT_CONSENT_REQUIRED");
    expect(hold).not.toHaveBeenCalled();
    expect(book).not.toHaveBeenCalled();
  });

  it("rejects oversized audio before calling a provider", async () => {
    const ai = speech("");
    const session = new VoiceSession("call-large", "+15551234567", ai, { sendAudio: vi.fn(), stopAudio: vi.fn() }, {
      greeting: "Welcome", businessHours: {}, voiceModel: "tts", timezone: "UTC",
    });
    await expect(session.receiveAudio(new ArrayBuffer(MAX_VOICE_FRAME_BYTES + 1))).rejects.toThrow("voice_audio_frame_too_large");
    expect(ai.transcribe).not.toHaveBeenCalled();
  });

  it("bounds retained transcripts and each model-visible caller turn", async () => {
    const ai = speech("x".repeat(MAX_VOICE_TURN_CHARS + 100));
    const session = new VoiceSession("call-bounded", "+15551234567", ai, { sendAudio: vi.fn(), stopAudio: vi.fn() }, {
      greeting: "Welcome", businessHours: {}, voiceModel: "tts", timezone: "UTC",
    }, { apiKey: "k", fetcher: llmFetch("Okay.") });
    for (let i = 0; i < MAX_VOICE_TRANSCRIPT_TURNS + 2; i++) await session.receiveAudio(new Uint8Array([1]).buffer);
    const transcript = session.getTranscript();
    expect(transcript).toHaveLength(MAX_VOICE_TRANSCRIPT_TURNS);
    expect(transcript.every((turn) => turn.text.length <= MAX_VOICE_TURN_CHARS)).toBe(true);
  });
});
