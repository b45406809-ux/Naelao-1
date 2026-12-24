import { putBytesCas, readTextWithHash } from "../script-engine/r2-cas.js";

/** P24.10: the one file operation a shared Project workflow has. It adds a file; nothing is ever overwritten. */
export function isWorkflowFileWrite(params: Record<string, unknown>): boolean {
  const { path, content } = params;
  return typeof path === "string" && path.length <= 200 && path.split("/").every((part) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part))
    && typeof content === "string" && new TextEncoder().encode(content).byteLength <= 131_072;
}

export async function addProjectFile(bucket: R2Bucket, prefix: string, file: { path: string; content: string }): Promise<Response> {
  const key = `${prefix}${file.path}`;
  try {
    await putBytesCas(bucket, key, new TextEncoder().encode(file.content), null);
  } catch {
    // A retried step finds its own file; anyone else's is left alone.
    const current = await readTextWithHash(bucket, key).catch(() => null);
    if (current?.text !== file.content) return Response.json({ error_code: "group_file_exists" }, { status: 409 });
  }
  return Response.json({ path: file.path, written: true });
}
