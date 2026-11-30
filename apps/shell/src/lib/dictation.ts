// Browser microphone capture for dictation. Pure helpers so the encoding choices are unit-testable.
//
// Root cause of the "mic transcribes wrong things" report (2026-11-30): the old path recorded `audio/webm;codecs=opus`, and the router
// handed those container bytes to Workers AI `@cf/openai/whisper` as a plain byte array. That binding expects a decodable audio file
// (it only got a WAV decode for Ogg, never for WebM), so the model heard garbage and returned plausible nonsense. Safari/iOS records
// `audio/mp4`, not WebM, so `new MediaRecorder(stream, { mimeType: "audio/webm" })` threw there and dictation was unavailable. The fix is to
// record in the first format the browser really supports, send those bytes unmodified with their true content type, and let
// OpenRouter's STT endpoint decode `webm`/`ogg`/`m4a` natively (`input_audio.format` is derived from the content type server side).

/** Most to least preferred. Opus in WebM/Ogg is the smallest speech format; MP4 is Safari's only option. */
export const DICTATION_MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"] as const;

/** First candidate the browser supports, or undefined to let MediaRecorder choose its own default (never a type it cannot encode). */
export function pickDictationMimeType(isTypeSupported: (type: string) => boolean): string | undefined {
  return DICTATION_MIME_CANDIDATES.find((type) => isTypeSupported(type));
}

/** Mono, speech-tuned capture. Sample rate is left to the browser: Opus/AAC encoders resample, and forcing one can fail on Safari. */
export const DICTATION_AUDIO_CONSTRAINTS: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };

/** Recordings shorter than this are taps, not speech; sending them only wastes quota. */
export const MIN_DICTATION_MS = 400;
/** Hard stop so a forgotten recording cannot exceed the server's limit. */
export const MAX_DICTATION_MS = 120_000;

/** Content type to upload: the recorder's real type with codec parameters kept (the server maps it to a provider format). */
export function dictationContentType(recorderMimeType: string, chunks: readonly Blob[]): string {
  return recorderMimeType || chunks.find((chunk) => chunk.type)?.type || "audio/webm";
}
