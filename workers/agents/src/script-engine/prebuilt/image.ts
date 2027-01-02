/**
 * image — make a picture and look at picture files. A model that can read pictures sees what `image.view`
 * returns (see perception.ts); the person sees one through ui.render {component:"image"}. Sound files are
 * turned into words here too.
 */
import type { PrebuiltOpContext, PrebuiltScript } from "./index.js";
import { MAX_REFERENCE_PICTURES } from "../image-generate.js";
import { readBinaryFile, writeBinaryFile } from "./r2-workspace.js";

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const MAX_VIEW_BYTES = 4 * 1024 * 1024;

async function generate(args: Record<string, unknown>, ctx: PrebuiltOpContext) {
  if (!ctx.env.generateImage) return { ok: false, reason: "Picture generation is not available in this run." };
  // What the picture model can't do is said plainly, before anything is spent.
  const size = String(args["resolution"] ?? args["size"] ?? "").trim();
  if (size && !/^(1k|1024(x1024)?)$/i.test(size)) return { ok: false, reason: `Pictures come out at about 1024 pixels. ${size} isn't possible.` };
  const from = [args["from"] ?? []].flat().map((path) => String(path).trim()).filter(Boolean);
  if (from.length > MAX_REFERENCE_PICTURES) return { ok: false, reason: `A picture can use at most ${MAX_REFERENCE_PICTURES} reference pictures, and ${from.length} were given.` };
  const references: Array<{ base64: string; mimeType: string }> = [];
  for (const path of from) {
    const seen = await view({ path }, ctx);
    if (!seen.ok) return seen;
    references.push({ base64: seen.image_base64!, mimeType: seen.mime_type! });
  }
  const made = await ctx.env.generateImage(String(args["prompt"] ?? ""), references);
  const requested = typeof args["path"] === "string" ? args["path"].trim() : "";
  const path = requested || `images/${crypto.randomUUID().slice(0, 8)}.${EXT[made.contentType] ?? "png"}`;
  await writeBinaryFile(ctx, path, made.bytes, made.contentType);
  ctx.env.madePictures?.push(path);
  // A plain result: text that tells the agent what to do is quarantined by the safety check.
  return { ok: true, path };
}

async function say(args: Record<string, unknown>, ctx: PrebuiltOpContext) {
  if (!ctx.env.speak) return { ok: false, reason: "Voice messages are not available in this run." };
  const requested = typeof args["path"] === "string" ? args["path"].trim() : "";
  if (requested && !/\.mp3$/i.test(requested)) throw new Error("audio.speak saves an mp3: give a path ending .mp3");
  const bytes = await ctx.env.speak(String(args["text"] ?? ""));
  const path = requested || `outbox/${crypto.randomUUID().slice(0, 8)}.mp3`;
  await writeBinaryFile(ctx, path, bytes, "audio/mpeg");
  ctx.env.madeSounds?.push(path);
  return { ok: true, path };
}

async function ask(args: Record<string, unknown>, ctx: PrebuiltOpContext) {
  if (!ctx.env.askModel) return { ok: false, reason: "Asking a model is not available in this run." };
  let picture: { base64: string; mimeType: string } | undefined;
  const clip = VIDEO[String(args["path"] ?? "").trim().split(".").pop()?.toLowerCase() ?? ""];
  if (clip) {
    const bytes = await readBinaryFile(ctx, String(args["path"]).trim(), MAX_VIEW_BYTES * 2);
    if (!bytes) return { ok: false, reason: `No video at ${String(args["path"])} (or it is over 8 MB).` };
    picture = { base64: base64Of(new Uint8Array(bytes)), mimeType: clip };
  } else if (args["path"] !== undefined) {
    const seen = await view(args, ctx);
    if (!seen.ok) return seen;
    picture = { base64: seen.image_base64!, mimeType: seen.mime_type! };
  }
  return { ok: true, answer: await ctx.env.askModel(String(args["prompt"] ?? ""), picture) };
}

async function view(args: Record<string, unknown>, ctx: PrebuiltOpContext) {
  const path = String(args["path"] ?? "").trim();
  const type = TYPE[path.split(".").pop()?.toLowerCase() ?? ""];
  if (!type) throw new Error("image.view needs the path of a png, jpg, webp or gif file");
  const bytes = await readBinaryFile(ctx, path, MAX_VIEW_BYTES);
  if (!bytes) return { ok: false, reason: `No picture at ${path} (or it is over 4 MB).` };
  return { ok: true, path, mime_type: type, image_base64: base64Of(new Uint8Array(bytes)) };
}

function base64Of(view: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < view.length; offset += 0x8000) binary += String.fromCharCode(...view.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

const VIDEO: Record<string, string> = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" };

const SOUND: Record<string, string> = { ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", mp3: "audio/mpeg", mpeg: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", wav: "audio/wav", webm: "audio/webm", flac: "audio/flac", aac: "audio/aac" };
const MAX_SOUND_BYTES = 4 * 1024 * 1024;

async function transcribe(args: Record<string, unknown>, ctx: PrebuiltOpContext) {
  if (!ctx.env.transcribeAudio) return { ok: false, reason: "Speech to text is not available in this run." };
  const path = String(args["path"] ?? "").trim();
  const type = SOUND[path.split(".").pop()?.toLowerCase() ?? ""];
  if (!type) throw new Error("audio.transcribe needs the path of an ogg, mp3, m4a, mp4, wav, webm, flac or aac file");
  const bytes = await readBinaryFile(ctx, path, MAX_SOUND_BYTES);
  if (!bytes) return { ok: false, reason: `No sound file at ${path} (or it is over 4 MB).` };
  const heard = await ctx.env.transcribeAudio(new Uint8Array(bytes), type);
  return heard.ok ? { ok: true, path, text: heard.text } : { ok: false, reason: heard.reason };
}

export const image: PrebuiltScript = {
  name: "image",
  description: "Make a picture from a description, look at picture files, turn sound files into words and words into a voice message.",
  domain: "filesystem",
  requires_tier: 1,
  paramHints: {
    "image.generate": "{prompt, path?, from?} — make a picture and save it in your files (costs about 1 cent). from: up to 5 pictures in your files to work from. Pictures are about 1024 pixels: 4K isn't possible, so say that if asked.",
    "image.view": "{path} — look at a picture in your files. You see it yourself on your next step, words included: never delegate it or look for an OCR tool.",
    "model.ask": "{prompt, path?} — ask a small model one question, about words, a picture file or a video (mp4, webm or mov, up to 8 MB). Just run it: it costs a fraction of a cent and needs no permission.",
    "audio.speak": "{text, path?} — say words aloud as a voice message (up to 1500 characters). It is delivered with your answer. Just run it: it needs no permission.",
    "audio.transcribe": "{path} — the words spoken in a sound file in your files (up to 4 MB, 5 minutes). Just run it: it needs no permission.",
  },
  operations: {
    async "image.generate"(args, ctx) { return generate(args, ctx); },
    async "image.view"(args, ctx) { return view(args, ctx); },
    async "model.ask"(args, ctx) { return ask(args, ctx); },
    async "audio.transcribe"(args, ctx) { return transcribe(args, ctx); },
    async "audio.speak"(args, ctx) { return say(args, ctx); },
  },
};
