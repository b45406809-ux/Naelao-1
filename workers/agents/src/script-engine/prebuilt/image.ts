/**
 * image — make a picture and look at picture files. A model that can read pictures sees what `image.view`
 * returns (see perception.ts); the person sees one through ui.render {component:"image"}.
 */
import type { PrebuiltOpContext, PrebuiltScript } from "./index.js";
import { readBinaryFile, writeBinaryFile } from "./r2-workspace.js";

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const MAX_VIEW_BYTES = 4 * 1024 * 1024;

async function generate(args: Record<string, unknown>, ctx: PrebuiltOpContext) {
  if (!ctx.env.generateImage) return { ok: false, reason: "Picture generation is not available in this run." };
  const made = await ctx.env.generateImage(String(args["prompt"] ?? ""));
  const requested = typeof args["path"] === "string" ? args["path"].trim() : "";
  const path = requested || `images/${crypto.randomUUID().slice(0, 8)}.${EXT[made.contentType] ?? "png"}`;
  await writeBinaryFile(ctx, path, made.bytes, made.contentType);
  ctx.env.madePictures?.push(path);
  // A plain result: text that tells the agent what to do is quarantined by the safety check.
  return { ok: true, path };
}

async function view(args: Record<string, unknown>, ctx: PrebuiltOpContext) {
  const path = String(args["path"] ?? "").trim();
  const type = TYPE[path.split(".").pop()?.toLowerCase() ?? ""];
  if (!type) throw new Error("image.view needs the path of a png, jpg, webp or gif file");
  const bytes = await readBinaryFile(ctx, path, MAX_VIEW_BYTES);
  if (!bytes) return { ok: false, reason: `No picture at ${path} (or it is over 4 MB).` };
  let binary = "";
  const view = new Uint8Array(bytes);
  for (let offset = 0; offset < view.length; offset += 0x8000) binary += String.fromCharCode(...view.subarray(offset, offset + 0x8000));
  return { ok: true, path, mime_type: type, image_base64: btoa(binary) };
}

export const image: PrebuiltScript = {
  name: "image",
  description: "Make a picture from a description, and look at picture files.",
  domain: "filesystem",
  requires_tier: 1,
  paramHints: {
    "image.generate": "{prompt, path?} — make a picture and save it in your files (costs about 1 cent).",
    "image.view": "{path} — look at a picture in your files. You see it yourself on your next step, words included: never delegate it or look for an OCR tool.",
  },
  operations: {
    async "image.generate"(args, ctx) { return generate(args, ctx); },
    async "image.view"(args, ctx) { return view(args, ctx); },
  },
};
