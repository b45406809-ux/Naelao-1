/** D12.M6.1: one picture from a text prompt, billed like any other model call. The most a call can cost is held
 *  before it is made, and the provider's own cost is what gets charged. */
export const DEFAULT_IMAGE_MODEL = "black-forest-labs/flux-3-image-klein"; // $0.009 for 1k on 2026-12-23
const MAX_COST_USD = 0.02;
const MAX_CREDITS = Math.ceil(MAX_COST_USD * 10_000);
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

export async function generateImage(ports: ImagePorts, prompt: string): Promise<GeneratedImage> {
  const text = prompt.trim();
  if (!text || text.length > 4000) throw new Error("image.generate needs a prompt of 1-4000 characters");
  const model = ports.model ?? DEFAULT_IMAGE_MODEL;
  const reservationId = `${ports.runId}:image:${crypto.randomUUID()}`;
  if (ports.projectSpend) {
    const held = await ports.projectSpend({ action: "reserve", reservation_id: reservationId, run_id: ports.runId, credits: MAX_CREDITS });
    if (!held.ok) throw new Error("This bot's daily spending limit does not allow another picture.");
  }
  const projectSettle = async (credits: number) => {
    await ports.projectSpend?.({ action: "settle_reservation", reservation_id: reservationId, run_id: ports.runId, credits });
  };
  const price = MAX_COST_USD / MAX_TOKENS;
  const reserved = await ports.billing("reserve", { reservation_id: reservationId, run_id: ports.runId, ...ports.attribution, model_id: model,
    price_snapshot: new Date().toISOString(), input_usd_per_token: price, output_usd_per_token: price, max_tokens: MAX_TOKENS, max_credits: MAX_CREDITS });
  if (!reserved.ok) {
    await ports.projectSpend?.({ action: "release_reservation", reservation_id: reservationId, run_id: ports.runId });
    throw new Error(reserved.status === 402 ? "The workspace has reached its plan's usage limit." : "Picture billing is unavailable right now.");
  }
  // From here the provider may have charged, so an unknown outcome keeps the held maximum.
  const uncertain = async () => { await ports.billing("settle", { reservation_id: reservationId, outcome: "uncertain", model_id: model }); };
  let response: Response;
  let body: { id?: string; data?: Array<{ b64_json?: string; media_type?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number } };
  try {
    response = await (ports.fetch ?? fetch)("https://openrouter.ai/api/v1/images", {
      method: "POST", headers: { authorization: `Bearer ${ports.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: text }), signal: AbortSignal.timeout(90_000),
    });
    body = await response.json() as typeof body;
  } catch (error) { await uncertain(); throw error; }
  const image = body.data?.[0];
  if (!response.ok || !image?.b64_json || image.b64_json.length > MAX_IMAGE_BYTES * 4 / 3) {
    await uncertain();
    throw new Error(`The picture could not be made (${response.status}).`);
  }
  const bytes = Uint8Array.from(atob(image.b64_json), (char) => char.charCodeAt(0)).buffer as ArrayBuffer;
  const cost = typeof body.usage?.cost === "number" && body.usage.cost >= 0 ? body.usage.cost : null;
  const generationId = response.headers.get("x-generation-id") ?? body.id ?? "";
  const settled = cost !== null && /^gen-[A-Za-z0-9-]{1,124}$/.test(generationId) && (await ports.billing("settle", {
    reservation_id: reservationId, outcome: "confirmed", model_id: model, generation_id: generationId, evidence_source: "openrouter_response",
    input_tokens: 0, output_tokens: Math.min(body.usage?.completion_tokens ?? 0, MAX_TOKENS), cost_usd: cost,
  })).ok;
  if (settled) await projectSettle(Math.min(Math.ceil(cost! * 10_000), MAX_CREDITS));
  else await uncertain();
  return { bytes, contentType: /^image\/(png|jpeg|webp)$/.test(image.media_type ?? "") ? image.media_type! : "image/png", model, costUsd: cost };
}
