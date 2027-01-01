"use client";

// Talking instead of typing: dictation into the composer, and a live call with the bot.

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { VoiceClient, type VoiceStatus } from "agents/voice/client";
import { RealtimeCallClient } from "@/lib/realtime-call";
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
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { onNotice(t("voice.noRecord")); return; }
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
      recorder.onerror = () => onNotice(t("voice.failed"));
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
          if (result.text) onText(result.text); else onNotice(t("voice.nothing"));
        } catch (error) { onNotice(userFacingErrorMessage(error, undefined, t("voice.writeFailed"))); } finally { setState("idle"); }
      };
      recorder.start(250);
      setState("recording");
    } catch { onNotice(t("voice.micBlocked")); }
  };
  return { state, toggle: () => void toggle() };
}

/** The ticket is short-lived, fetched only after a tap and never stored. */
export function useVoiceCall({ spaceId, session, projectId, sessionId }: { spaceId: string; session: SessionCredentials; projectId?: string | undefined; sessionId: string | null }) {
  const clientRef = React.useRef<VoiceClient | null>(null);
  const realtimeRef = React.useRef<RealtimeCallClient | null>(null);
  const [status, setStatus] = React.useState<VoiceStatus>("idle");
  const [lines, setLines] = React.useState<Array<{ role: string; text: string }>>([]);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [on, setOn] = React.useState(false);
  const drop = React.useCallback(() => { clientRef.current?.endCall(); clientRef.current?.disconnect(); clientRef.current = null; realtimeRef.current?.end(); realtimeRef.current = null; }, []);
  React.useEffect(() => drop, [drop]);
  const start = async () => {
    if (!sessionId || clientRef.current || realtimeRef.current) return;
    setOn(true); setError(""); setNotice(""); setLines([]);
    try {
      const ticket = await requestOwnerVoiceTicket(spaceId, sessionId, session, projectId);
      const failed = (cause: unknown) => {
        drop(); setStatus("idle");
        setError(cause instanceof ApiError && cause.status === 403 ? t("voice.ownerOnly") : userFacingErrorMessage(cause, undefined, t("voice.callFailed")));
      };
      // Speech to text, the usual planner, then text to speech.
      const basic = async (use: typeof ticket) => {
        const client = new VoiceClient({ agent: use.agent, name: use.name, host: getAgentVoiceHost(), query: { ticket: use.ticket }, maxTranscriptMessages: 24 });
        client.addEventListener("statuschange", setStatus);
        client.addEventListener("transcriptchange", (messages) => setLines(messages.slice(-4).map(({ role, text }) => ({ role, text }))));
        client.addEventListener("error", (message) => { if (message) setError(message); });
        clientRef.current = client;
        client.connect();
        await client.startCall();
      };
      if (ticket.mode === "realtime") {
        const realtime = new RealtimeCallClient({
          url: async (again) => {
            const next = again ? await requestOwnerVoiceTicket(spaceId, sessionId, session, projectId) : ticket;
            return `${getAgentVoiceHost().startsWith("localhost") ? "ws" : "wss"}://${getAgentVoiceHost()}/voice-realtime/${next.name}?ticket=${encodeURIComponent(next.ticket)}`;
          },
          onStatus: setStatus,
          onLine: (role, text) => setLines((current) => [...current, { role, text }].slice(-4)),
          onError: (reason) => setError(t(reason === "voice_line_busy" ? "voice.lineBusy" : "voice.callFailed")),
          onUnavailable: () => {
            if (realtimeRef.current !== realtime) return;
            setNotice(t("voice.basicCall"));
            setStatus("idle");
            void requestOwnerVoiceTicket(spaceId, sessionId, session, projectId)
              .then(async (next) => { if (realtimeRef.current !== realtime) return; realtimeRef.current = null; await basic(next); })
              .catch(failed);
          },
        });
        realtimeRef.current = realtime;
        await realtime.start();
        return;
      }
      await basic(ticket);
    } catch (cause) {
      drop(); setStatus("idle");
      setError(cause instanceof ApiError && cause.status === 403 ? t("voice.ownerOnly") : userFacingErrorMessage(cause, undefined, t("voice.callFailed")));
    }
  };
  const typed = React.useCallback((text: string) => realtimeRef.current?.typed(text), []);
  return { on, status, lines, error, notice, typed, start: () => void start(), end: () => { drop(); setStatus("idle"); setOn(false); setError(""); setNotice(""); } };
}
