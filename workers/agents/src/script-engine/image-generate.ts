import { withPrivateHosts, GLM_5_3_FLASH_MODEL } from "@naelao/billing-core";
import { OPENROUTER_CHAT_COMPLETIONS_URL, openRouterChatRouting, openRouterModelId } from "../shared/ai-client.js";
import { DEFAULT_MEDIA_MODELS } from "../shared/media-models.js";
/** D12.M6.1: one picture from a text prompt, billed like any other model call. The most a call can cost is held
 *  before it is made, and the provider's own cost is what gets charged. */
const DEFAULT_VISION_MODEL = DEFAULT_MEDIA_MODELS.visionModel;
export const DEFAULT_IMAGE_MODEL = "microsoft/mai-image-2.7-flash"; // $10 per million picture tokens on 2027-01-01
/** The most reference pictures the model takes. It has no size choice: pictures come out at about 1K. */
export const MAX_REFERENCE_PICTURES = 5;
const MAX_COST_USD = 0.02;
const MAX_REFERENCE_COST_USD = 0.05;
const MAX_TOKENS = 10_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface ImagePorts {
  apiKey: string;
  model?: string | undefined;
  /** POST to the billing worker's model-call reservation routes. */
  billing(action: "reserve" | "settle", body: Record<string, unknown>): Promise<Response>;
  /** The Project's daily spend cap. Absent for a Space run. */
  projectSpend?: ((body: Record<string, unknown>) => Promise<Response>) | undefined;
  attribution: { space_id: string; project_id: string | null; payer_id: string; originator_user_id?: string };
  runId: string;
  fetch?: typeof fetch;
}

export interface GeneratedImage { bytes: ArrayBuffer; contentType: string; model: string; costUsd: number | null }

/** Holds the most one call can cost before it is made. `uncertain` keeps that hold; `confirm` charges the
 *  provider's own cost, and falls back to the hold when there is no receipt for it. */
async function holdCall(ports: ImagePorts, call: { kind: "image" | "model"; model: string; maxCostUsd: number; maxTokens: number; refused: string; unavailable: string }) {
  const maxCredits = Math.ceil(call.maxCostUsd * 10_000);
  const reservationId = `${ports.runId}:${call.kind}:${crypto.randomUUID()}`;
  if (ports.projectSpend) {
    const held = await ports.projectSpend({ action: "reserve", reservation_id: reservationId, run_id: ports.runId, credits: maxCredits });
    if (!held.ok) throw new Error(call.refused);
  }
  const price = call.maxCostUsd / call.maxTokens;
  const reserved = await ports.billing("reserve", { reservation_id: reservationId, run_id: ports.runId, ...ports.attribution, model_id: call.model,
    price_snapshot: new Date().toISOString(), input_usd_per_token: price, output_usd_per_token: price, max_tokens: call.maxTokens, max_credits: maxCredits });
  if (!reserved.ok) {
    await ports.projectSpend?.({ action: "release_reservation", reservation_id: reservationId, run_id: ports.runId });
    throw new Error(reserved.status === 402 ? "The workspace has reached its plan's usage limit." : call.unavailable);
  }
  // From here the provider may have charged, so an unknown outcome keeps the held maximum.
  const uncertain = async () => { await ports.billing("settle", { reservation_id: reservationId, outcome: "uncertain", model_id: call.model }); };
  const confirm = async (generationId: string, usage: { inputTokens: number; outputTokens: number; costUsd: number | null }) => {
    const { inputTokens, outputTokens, costUsd } = usage;
    const settled = costUsd !== null && /^gen-[A-Za-z0-9-]{1,124}$/.test(generationId) && (await ports.billing("settle", {
      reservation_id: reservationId, outcome: "confirmed", model_id: call.model, generation_id: generationId, evidence_source: "openrouter_response",
      input_tokens: inputTokens, output_tokens: Math.min(outputTokens, call.maxTokens - inputTokens), cost_usd: costUsd,
    })).ok;
    if (settled) await ports.projectSpend?.({ action: "settle_reservation", reservation_id: reservationId, run_id: ports.runId, credits: Math.min(Math.ceil(costUsd! * 10_000), maxCredits) });
    else await uncertain();
  };
  return { uncertain, confirm };
}

const costOf = (value: unknown): number | null => typeof value === "number" && value >= 0 ? value : null;

export interface ReferencePicture { base64: string; mimeType: string }

export async function generateImage(ports: ImagePorts, prompt: string, references: ReferencePicture[] = []): Promise<GeneratedImage> {
  const text = prompt.trim();
  if (!text || text.length > 4000) throw new Error("image.generate needs a prompt of 1-4000 characters");
  if (references.length > MAX_REFERENCE_PICTURES) throw new Error(`A picture can be made from at most ${MAX_REFERENCE_PICTURES} reference pictures.`);
  const model = ports.model ?? DEFAULT_IMAGE_MODEL;
  const hold = await holdCall(ports, { kind: "image", model, maxCostUsd: references.length ? MAX_REFERENCE_COST_USD : MAX_COST_USD, maxTokens: MAX_TOKENS,
    refused: "This bot's daily spending limit does not allow another picture.", unavailable: "Picture billing is unavailable right now." });
  let response: Response;
  let body: { id?: string; data?: Array<{ b64_json?: string; media_type?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } };
  try {
    response = await (ports.fetch ?? fetch)("https://openrouter.ai/api/v1/images", {
      method: "POST", headers: { authorization: `Bearer ${ports.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(withPrivateHosts({ model, prompt: text,
        ...(references.length ? { input_references: references.map((picture) => ({ type: "image_url", image_url: { url: `data:${picture.mimeType};base64,${picture.base64}` } })) } : {}) })), signal: AbortSignal.timeout(90_000),
    });
    body = await response.json() as typeof body;
  } catch (error) { await hold.uncertain(); throw error; }
  const image = body.data?.[0];
  if (!response.ok || !image?.b64_json || image.b64_json.length > MAX_IMAGE_BYTES * 4 / 3) {
    await hold.uncertain();
    throw new Error(`The picture could not be made (${response.status}).`);
  }
  const bytes = Uint8Array.from(atob(image.b64_json), (char) => char.charCodeAt(0)).buffer as ArrayBuffer;
  const cost = costOf(body.usage?.cost);
  await hold.confirm(response.headers.get("x-generation-id") ?? body.id ?? "", { inputTokens: 0, outputTokens: Math.min(body.usage?.completion_tokens ?? 0, MAX_TOKENS), costUsd: cost });
  return { bytes, contentType: /^image\/(png|jpeg|webp)$/.test(image.media_type ?? "") ? image.media_type! : "image/png", model, costUsd: cost };
}

/** Held per token, well above what either fixed model charges. The hold follows the question, so a small one fits a
 *  small daily cap. */
const ASK_HOLD_USD_PER_TOKEN = 0.000001;
const ASK_PICTURE_TOKENS = 6000;
/** The cheapest model that takes video (checked 2026-12-24); its list price is a tenth of what is held per token. */
const VIDEO_MODEL = "openrouter/qwen/qwen4-35b-a3b";
const ASK_VIDEO_TOKENS = 30_000;
const VIDEO_HOLD_USD_PER_TOKEN = 0.0000002;
/** What the provider counts around the question itself. */
const ASK_OVERHEAD_TOKENS = 200;
const ASK_MAX_TOKENS = 40_000;
const ASK_MAX_CHARS = 60_000;
const ASK_MAX_OUTPUT = 2_000;

/** `model.ask`: one question to a model from the bot or its code, about words or a picture, on a fixed cheap model. */
export async function askModel(ports: ImagePorts, prompt: string, picture?: { base64: string; mimeType: string }): Promise<string> {
  const text = prompt.trim();
  if (!text || text.length > ASK_MAX_CHARS) throw new Error(`model.ask needs a prompt of 1-${ASK_MAX_CHARS} characters`);
  const video = Boolean(picture?.mimeType.startsWith("video/"));
  const model = video ? VIDEO_MODEL : picture ? DEFAULT_VISION_MODEL : GLM_5_3_FLASH_MODEL;
  const maxTokens = Math.min(ASK_MAX_TOKENS, Math.ceil(text.length / 2) + ASK_OVERHEAD_TOKENS + (video ? ASK_VIDEO_TOKENS : picture ? ASK_PICTURE_TOKENS : 0) + ASK_MAX_OUTPUT);
  const hold = await holdCall(ports, { kind: "model", model, maxCostUsd: maxTokens * (video ? VIDEO_HOLD_USD_PER_TOKEN : ASK_HOLD_USD_PER_TOKEN), maxTokens,
    refused: "This bot's daily spending limit does not allow another model call.", unavailable: "Model billing is unavailable right now." });
  let response: Response;
  let body: { id?: string; choices?: Array<{ message?: { content?: unknown } }>; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } };
  try {
    response = await (ports.fetch ?? fetch)(OPENROUTER_CHAT_COMPLETIONS_URL, {
      method: "POST", headers: { authorization: `Bearer ${ports.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(withPrivateHosts({ model: openRouterModelId(model), max_tokens: ASK_MAX_OUTPUT, usage: { include: true }, ...openRouterChatRouting(),
        messages: [{ role: "user", content: picture
          ? [{ type: "text", text }, video ? { type: "video_url", video_url: { url: `data:${picture.mimeType};base64,${picture.base64}` } }
            : { type: "image_url", image_url: { url: `data:${picture.mimeType};base64,${picture.base64}` } }]
          : text }] })),
      signal: AbortSignal.timeout(90_000),
    });
    body = await response.json() as typeof body;
  } catch (error) { await hold.uncertain(); throw error; }
  const answer = body.choices?.[0]?.message?.content;
  if (!response.ok || typeof answer !== "string") {
    await hold.uncertain();
    throw new Error(`The model did not answer (${response.status}).`);
  }
  const inputTokens = Math.min(body.usage?.prompt_tokens ?? 0, maxTokens - ASK_MAX_OUTPUT);
  await hold.confirm(response.headers.get("x-generation-id") ?? body.id ?? "", { inputTokens, outputTokens: body.usage?.completion_tokens ?? 0, costUsd: costOf(body.usage?.cost) });
  return answer;
}

const SPEECH_MODEL = "qwen/qwen-audio-3.1-tts-flash";
const SPEECH_VOICE = "longanhuan_v3.1";
const SPEECH_MAX_CHARS = 1500;

/** `audio.speak`: words as an MP3 in one fixed voice, held by their length and settled on the provider's own cost. */
export async function speak(ports: ImagePorts, words: string): Promise<ArrayBuffer> {
  const text = words.trim();
  if (!text || text.length > SPEECH_MAX_CHARS) throw new Error(`audio.speak needs text of 1-${SPEECH_MAX_CHARS} characters`);
  const maxTokens = text.length * 4 + 500;
  const hold = await holdCall(ports, { kind: "model", model: SPEECH_MODEL, maxCostUsd: maxTokens * 0.000003, maxTokens,
    refused: "This bot's daily spending limit does not allow another voice message.", unavailable: "Speech billing is unavailable right now." });
  let response: Response;
  let bytes: ArrayBuffer;
  try {
    response = await (ports.fetch ?? fetch)("https://openrouter.ai/api/v1/audio/speech", {
      method: "POST", headers: { authorization: `Bearer ${ports.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(withPrivateHosts({ model: SPEECH_MODEL, input: text, voice: SPEECH_VOICE, response_format: "mp3" })), signal: AbortSignal.timeout(90_000),
    });
    bytes = await response.arrayBuffer();
  } catch (error) { await hold.uncertain(); throw error; }
  if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("audio/") || !bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) {
    await hold.uncertain();
    throw new Error(`The voice message could not be made (${response.status}).`);
  }
  const id = response.headers.get("x-generation-id") ?? "";
  // The cost appears a moment after the audio; if it is not there yet the held amount stands.
  const cost = await (ports.fetch ?? fetch)(`https://openrouter.ai/api/v1/generation?id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${ports.apiKey}` }, signal: AbortSignal.timeout(10_000) })
    .then(async (found) => found.ok ? costOf((await found.json() as { data?: { total_cost?: unknown } }).data?.total_cost) : null).catch(() => null);
  await hold.confirm(id, { inputTokens: text.length, outputTokens: maxTokens - text.length, costUsd: cost });
  return bytes;
}
