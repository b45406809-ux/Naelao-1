/** D12.M6.1: pictures on chat channels, both ways. */
import { appendUiBlocks, splitUiBlocks } from "@naelao/agent-sdk";

const PICTURE_LIMIT = 3;

/** A reply as a channel can carry it: its words, then its pictures. Other on-screen cards stay in the app. */
export function splitChannelReply(output: string): { text: string; pictures: Array<{ path: string; caption: string }>; sounds: string[] } {
  const words: string[] = [];
  const pictures: Array<{ path: string; caption: string }> = [];
  const sounds: string[] = [];
  for (const segment of splitUiBlocks(output)) {
    if (segment.type === "text") words.push(segment.text.trim());
    else if (segment.render.component === "audio" && sounds.length < PICTURE_LIMIT) sounds.push(segment.render.props.path.replace(/^\/?(workspace\/)?/, ""));
    else if (segment.render.component === "image" && pictures.length < PICTURE_LIMIT) {
      const { path, alt, title } = segment.render.props;
      pictures.push({ path: path.replace(/^\/?(workspace\/)?/, ""), caption: (title ?? alt ?? "").slice(0, 900) });
    } else words.push(`(There is a ${segment.render.component} to see in the Naelao app.)`);
  }
  return { text: words.filter(Boolean).join("\n\n"), pictures, sounds };
}

/** A picture the run made is part of its answer, whether or not the bot also chose to show it. */
export function appendMadePictures(answer: string, paths: readonly string[], sounds: readonly string[] = []): string {
  const clean = (path: string) => path.replace(/^\/?(workspace\/)?/, "");
  const shown = new Set(splitUiBlocks(answer).flatMap((segment) =>
    segment.type === "ui" && segment.render.component === "image" ? [clean(segment.render.props.path)] : []));
  return appendUiBlocks(answer, [...paths.filter((path) => !shown.has(clean(path)))
    .map((path) => ({ component: "image" as const, props: { path: clean(path) } })),
    ...sounds.map((path) => ({ component: "audio" as const, props: { path: clean(path) } }))]);
}

export interface SentPicture { name: string; mimeType: string; bytes: ArrayBuffer }

export interface InboundPictureQuery { db: D1Database; tenantId: string; spaceId: string; taskId: string }

/** Copies the pictures sent with one message into the bot's files and returns their paths. */
export async function saveInboundPictures(
  query: InboundPictureQuery,
  read: (objectKey: string) => Promise<ArrayBuffer | null>,
  save: (path: string, picture: SentPicture) => Promise<void>,
): Promise<string[]> {
  const { results } = await query.db.prepare(
    `SELECT id, object_key, filename, mime_type FROM channel_attachments
     WHERE tenant_id=? AND space_id=? AND task_id=? AND mime_type LIKE 'image/%' AND expires_at>? ORDER BY id LIMIT ${PICTURE_LIMIT}`,
  ).bind(query.tenantId, query.spaceId, query.taskId, new Date().toISOString())
    .all<{ id: string; object_key: string; filename: string; mime_type: string }>();
  const saved: string[] = [];
  for (const row of results) {
    const bytes = await read(row.object_key);
    if (!bytes) continue;
    const extension = /^image\/(png|webp|gif)$/.exec(row.mime_type)?.[1] ?? "jpg";
    const path = `inbox/${row.id.slice(3, 15)}.${extension}`;
    // A redelivered message finds its picture already saved.
    try { await save(path, { name: row.filename, mimeType: row.mime_type, bytes }); } catch (error) {
      if (!(error instanceof Error && error.name === "ConflictError")) throw error;
    }
    saved.push(path);
  }
  return saved;
}

/** The person's chat message as it is kept: their words, then one line per picture so the app can show it. */
export const messageWithPictures = (words: string, paths: readonly string[]): string =>
  [words.slice(0, 7_800), ...paths.map((path) => `![picture](${path})`)].filter(Boolean).join("\n");

export const picturesNote = (paths: readonly string[]): string => paths.length
  ? `\n\nThey sent ${paths.length === 1 ? "a picture" : "pictures"}, saved in your files: ${paths.join(", ")}. Look with image.view before answering.`
  : "";

export interface SentFile { path: string; mimeType: string; bytes: ArrayBuffer }

/** Everything else sent with one message (voice notes, audio, video, documents), copied into the bot's files. */
export async function saveInboundFiles(
  query: InboundPictureQuery,
  read: (objectKey: string) => Promise<ArrayBuffer | null>,
  save: (path: string, file: SentPicture) => Promise<void>,
): Promise<SentFile[]> {
  const { results } = await query.db.prepare(
    `SELECT id, object_key, filename, mime_type FROM channel_attachments
     WHERE tenant_id=? AND space_id=? AND task_id=? AND mime_type NOT LIKE 'image/%' AND expires_at>? ORDER BY id LIMIT ${PICTURE_LIMIT}`,
  ).bind(query.tenantId, query.spaceId, query.taskId, new Date().toISOString())
    .all<{ id: string; object_key: string; filename: string; mime_type: string }>();
  const saved: SentFile[] = [];
  for (const row of results) {
    const bytes = await read(row.object_key);
    if (!bytes) continue;
    const mimeType = row.mime_type.toLowerCase().split(";")[0]!.trim();
    const extension = /\.([a-z0-9]{1,8})$/i.exec(row.filename)?.[1] ?? /^(?:audio|video)\/([a-z0-9]{1,8})$/.exec(mimeType)?.[1] ?? "bin";
    const path = `inbox/${row.id.slice(3, 15)}.${extension.toLowerCase()}`;
    try { await save(path, { name: row.filename, mimeType, bytes }); } catch (error) {
      if (!(error instanceof Error && error.name === "ConflictError")) throw error;
    }
    saved.push({ path, mimeType, bytes });
  }
  return saved;
}

/** What a spoken message is kept as in the chat: the words, marked as heard rather than typed. */
export const messageWithVoice = (words: string, transcripts: readonly string[]): string =>
  [words, ...transcripts.map((heard) => `🎤 ${heard.trim()}`)].filter(Boolean).join("\n");

/** A skill of this name, saved by the person, replaces the default handling of what they send. */
export const INCOMING_MEDIA_SKILL = "incoming-media";

export function filesNote(paths: readonly string[], unheard: readonly string[], heard: number, ownSkill = false): string {
  const lines: string[] = [];
  if (heard) lines.push("The 🎤 lines are what they said aloud, turned into text by a machine that can mishear. Answer it like a typed message.");
  if (unheard.length) lines.push(`Their voice message is saved in your files as ${unheard.join(", ")}, but it could not be turned into text. Say so plainly, or try another way with your tools.`);
  if (paths.length) lines.push(`They sent ${paths.length === 1 ? "a file" : "files"}, saved in your files: ${paths.join(", ")}.`);
  if (ownSkill) lines.push(`This Space has its own skill for what people send. Run \`skill read ${INCOMING_MEDIA_SKILL}\` and follow it.`);
  return lines.length ? `\n\n${lines.join("\n")}` : "";
}
