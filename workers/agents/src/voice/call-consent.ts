/** Fixed AI disclosure spoken at call start (D13.M7). */
export const AI_DISCLOSURE_TEXT = "You're speaking with an automated assistant.";

export type RecordingConsent = "unknown" | "granted" | "denied";

export interface CallPolicyInput {
  /** Defaults to on; only an explicit `false` turns the disclosure off. */
  aiDisclosure?: boolean;
  /** Jurisdictions that need every party to consent before recording (two-party consent). */
  twoPartyConsent?: boolean;
  recordingConsent?: RecordingConsent;
  /** The bot wants to record the call. Recording is never implied. */
  recordingRequested?: boolean;
  /** The bot wants speech input (the AI receptionist). Off unless enabled. */
  allowSpeechInput?: boolean;
}

export interface CallPolicy {
  disclosure: boolean;
  /** Consent was refused: the caller only reaches the keypad menu. */
  keypadOnly: boolean;
  /** Caller audio may be sent to STT. */
  allowTranscription: boolean;
  allowSpeechInput: boolean;
  allowRecording: boolean;
}

/** Resolves what a call may do. Consent denied means keypad only, with no audio to STT or storage. */
export function resolveCallPolicy(input: CallPolicyInput): CallPolicy {
  const consent: RecordingConsent = input.recordingConsent ?? "unknown";
  const keypadOnly = consent === "denied";
  const consentSatisfied = !input.twoPartyConsent || consent === "granted";
  const allowTranscription = !keypadOnly && consentSatisfied;
  return {
    disclosure: input.aiDisclosure !== false,
    keypadOnly,
    allowTranscription,
    allowSpeechInput: allowTranscription && input.allowSpeechInput === true,
    allowRecording: allowTranscription && input.recordingRequested === true,
  };
}

function xmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Puts the AI disclosure in front of the first TwiML response when the policy requires it. */
export function prependCallStartDisclosure(twiml: string, policy: CallPolicy): string {
  if (!policy.disclosure) return twiml;
  return `<Say>${xmlText(AI_DISCLOSURE_TEXT)}</Say>${twiml}`;
}
