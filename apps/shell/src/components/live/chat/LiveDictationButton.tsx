"use client";

import * as React from "react";
import { transcribeVoice, type SessionCredentials } from "../../../lib/api";
import { DICTATION_AUDIO_CONSTRAINTS, MAX_DICTATION_MS, MIN_DICTATION_MS, dictationContentType, pickDictationMimeType } from "../../../lib/dictation";
import { userFacingErrorMessage } from "../../../lib/user-facing-errors";

type Capture = {
  stream?: MediaStream;
  recorder?: MediaRecorder;
  timeout?: number;
};

function releaseCapture(capture: Capture) {
  if (capture.timeout !== undefined) window.clearTimeout(capture.timeout);
  const recorder = capture.recorder;
  if (recorder) {
    recorder.onstop = null;
    recorder.ondataavailable = null;
    recorder.onerror = null;
    if (recorder.state !== "inactive") recorder.stop();
  }
  capture.stream?.getTracks().forEach((track) => track.stop());
}

/** A draft-only recording. The parent keys this control to a single conversation. */
export function LiveDictationButton({
  spaceId, session, projectId, chatId, onTranscript, onNotice,
}: {
  spaceId: string;
  session: SessionCredentials;
  projectId?: string;
  chatId?: string;
  onTranscript: (text: string) => void;
  onNotice: (notice: string) => void;
}) {
  const active = React.useRef<Capture | null>(null);
  const [phase, setPhase] = React.useState<"idle" | "requesting" | "recording" | "transcribing">("idle");

  React.useLayoutEffect(() => () => {
    const capture = active.current;
    active.current = null;
    if (capture) releaseCapture(capture);
  }, []);

  async function toggle() {
    const current = active.current;
    if (current) {
      if (current.recorder?.state === "recording") current.recorder.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onNotice("Voice dictation is not supported by this browser.");
      return;
    }
    const capture: Capture = {};
    active.current = capture;
    setPhase("requesting");
    function finish() {
      if (active.current !== capture) return;
      active.current = null;
      releaseCapture(capture);
      setPhase("idle");
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: DICTATION_AUDIO_CONSTRAINTS });
      if (active.current !== capture) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      capture.stream = stream;
      const mimeType = pickDictationMimeType((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      capture.recorder = recorder;
      const startedAt = Date.now();
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => {
        if (active.current !== capture) return;
        finish();
        onNotice("Microphone recording failed.");
      };
      recorder.onstop = async () => {
        if (active.current !== capture) return;
        releaseCapture(capture);
        delete capture.recorder;
        delete capture.stream;
        delete capture.timeout;
        const durationMs = Date.now() - startedAt;
        const audio = new Blob(chunks, { type: dictationContentType(recorder.mimeType, chunks) });
        if (!audio.size || durationMs < MIN_DICTATION_MS) {
          finish();
          return;
        }
        setPhase("transcribing");
        try {
          const result = await transcribeVoice(spaceId, audio, session, {
            ...(projectId ? { projectId } : {}),
            ...(chatId ? { chatId } : {}),
            durationMs,
          });
          if (active.current !== capture) return;
          if (result.text.trim()) onTranscript(result.text);
          else onNotice("No speech was heard. Try again, closer to the microphone.");
        } catch (error) {
          if (active.current === capture) onNotice(userFacingErrorMessage(error, undefined, "Voice transcription failed"));
        } finally {
          finish();
        }
      };
      recorder.start(250);
      capture.timeout = window.setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, MAX_DICTATION_MS);
      setPhase("recording");
    } catch (error) {
      if (active.current !== capture) return;
      finish();
      onNotice(error instanceof Error && error.name === "NotAllowedError"
        ? "Microphone access was denied."
        : "Could not start microphone recording.");
    }
  }

  const recording = phase === "recording";
  const label = recording ? "Stop dictation" : phase === "requesting" ? "Requesting microphone…" : phase === "transcribing" ? "Transcribing…" : "Dictate message";
  return (
    <button type="button" className="lcz-icon" onClick={() => void toggle()} disabled={phase === "requesting" || phase === "transcribing"}
      aria-label={label} aria-pressed={recording} title={label}>
      {recording ? <span className="lcz-stop-square" aria-hidden="true" /> : phase === "transcribing" ? <span aria-hidden="true">…</span> : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <rect x="9" y="3" width="6" height="12" rx="3" />
          <path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-3 0h6" />
        </svg>
      )}
    </button>
  );
}
