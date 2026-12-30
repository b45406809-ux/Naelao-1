"use client";

// Talking instead of typing: dictation into the composer, and a live call with the bot.

import * as React from "react";
import { VoiceClient, type VoiceStatus } from "agents/voice/client";
import { ApiError, getAgentVoiceHost, requestOwnerVoiceTicket, transcribeVoice, type SessionCredentials } from "@/lib/api";
import { DICTATION_AUDIO_CONSTRAINTS, MAX_DICTATION_MS, MIN_DICTATION_MS, dictationContentType, pickDictationMimeType } from "@/lib/dictation";
import { userFacingErrorMessage } from "@/lib/user-facing-errors";

export function useDictation({ spaceId, session, projectId, sessionId, onText, onNotice }: { spaceId: string; session: SessionCredentials; projectId?: string | undefined; sessionId?: string | null | undefined; onText: (text: string) => void; onNotice: (text: string) => void }) {
  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const [state, setState] = React.useState<"idle" | "recording" | "writing">("idle");
  React.useEffect(() => () => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);
  const toggle = async () => {
    if (state === "recording") { recorderRef.current?.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { onNotice("This browser can't record your voice."); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: DICTATION_AUDIO_CONSTRAINTS });
      streamRef.current = stream;
      const chunks: Blob[] = [];
      // Record in a format this browser can really encode (Safari has no WebM) and upload it untouched.
      const mimeType = pickDictationMimeType((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      const startedAt = Date.now();
      const limit = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, MAX_DICTATION_MS);
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => onNotice("The recording failed. Try again.");
      recorder.onstop = async () => {
        window.clearTimeout(limit);
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        const durationMs = Date.now() - startedAt;
        const blob = new Blob(chunks, { type: dictationContentType(recorder.mimeType, chunks) });
        if (!blob.size || durationMs < MIN_DICTATION_MS) { setState("idle"); return; }
        setState("writing");
        try {
          const result = await transcribeVoice(spaceId, blob, session, { ...(projectId ? { projectId } : {}), ...(sessionId ? { chatId: sessionId } : {}), durationMs });
          if (result.text) onText(result.text); else onNotice("I didn't hear anything. Try again, closer to the microphone.");
        } catch (error) { onNotice(userFacingErrorMessage(error, undefined, "I couldn't write that down. Try again.")); } finally { setState("idle"); }
      };
      recorder.start(250);
      setState("recording");
    } catch { onNotice("The microphone is blocked. Allow it in your browser and try again."); }
  };
  return { state, toggle: () => void toggle() };
}

/** The ticket is short-lived, fetched only after a tap and never stored. */
export function useVoiceCall({ spaceId, session, projectId, sessionId }: { spaceId: string; session: SessionCredentials; projectId?: string | undefined; sessionId: string | null }) {
  const clientRef = React.useRef<VoiceClient | null>(null);
  const [status, setStatus] = React.useState<VoiceStatus>("idle");
  const [lines, setLines] = React.useState<Array<{ role: string; text: string }>>([]);
  const [error, setError] = React.useState("");
  const [on, setOn] = React.useState(false);
  const drop = React.useCallback(() => { clientRef.current?.endCall(); clientRef.current?.disconnect(); clientRef.current = null; }, []);
  React.useEffect(() => drop, [drop]);
  const start = async () => {
    if (!sessionId || clientRef.current) return;
    setOn(true); setError(""); setLines([]);
    try {
      const ticket = await requestOwnerVoiceTicket(spaceId, sessionId, session, projectId);
      const client = new VoiceClient({ agent: ticket.agent, name: ticket.name, host: getAgentVoiceHost(), query: { ticket: ticket.ticket }, maxTranscriptMessages: 24 });
      client.addEventListener("statuschange", setStatus);
      client.addEventListener("transcriptchange", (messages) => setLines(messages.slice(-4).map(({ role, text }) => ({ role, text }))));
      client.addEventListener("error", (message) => { if (message) setError(message); });
      clientRef.current = client;
      client.connect();
      await client.startCall();
    } catch (cause) {
      drop(); setStatus("idle");
      setError(cause instanceof ApiError && cause.status === 403 ? "Only an owner or admin of this Space can start a call." : userFacingErrorMessage(cause, undefined, "The call didn't start. Try again."));
    }
  };
  return { on, status, lines, error, start: () => void start(), end: () => { drop(); setStatus("idle"); setOn(false); setError(""); } };
}
