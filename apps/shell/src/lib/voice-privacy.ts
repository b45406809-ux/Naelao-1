// The owner approved this wording word for word (2027-01-01). Change it only with a new approval.
// Staging only: the staging build sets the flag, the production build does not.
export const VOICE_PRIVACY_ON = () => process.env.NEXT_PUBLIC_VOICE_PRIVACY === "1";

export const VOICE_PRIVACY_TEXT = "When you use voice, your audio, or the text to be read aloud, is sent through OpenRouter to the company that runs the voice model. This covers live calls, spoken replies, speech your bots create, and dictation. These companies do not train their models on your content, but some of them store it. Speech made with Qwen, and Grok speech and dictation, may be kept for 30 days, and Gemini dictation for 55 days. OpenAI, Meta and Fish Audio may also store your content, and they don't state for how long. The standard dictation choice does not store it.";
