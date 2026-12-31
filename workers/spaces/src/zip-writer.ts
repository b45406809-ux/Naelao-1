// A small streaming zip writer: one entry is compressed at a time and finished parts go to R2 multipart upload,
// so the whole archive is never held in memory. No zip64: the caller keeps an archive under 4 GiB and 65 535 entries.

const PART = 8 * 1024 * 1024;
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC[(c ^ byte) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const deflate = async (bytes: Uint8Array) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());

/** Little-endian record: [value, width in bytes] pairs. */
function record(fields: Array<[number, 2 | 4]>): Uint8Array {
  const out = new Uint8Array(fields.reduce((sum, [, width]) => sum + width, 0)), view = new DataView(out.buffer);
  let at = 0;
  for (const [value, width] of fields) {
    if (width === 2) view.setUint16(at, value, true); else view.setUint32(at, value, true);
    at += width;
  }
  return out;
}

export async function createZipUpload(bucket: R2Bucket, key: string) {
  const upload = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: "application/zip" } });
  const parts: R2UploadedPart[] = [], directory: Uint8Array[] = [];
  let buffer = new Uint8Array(PART), used = 0, offset = 0;

  // R2 requires every part but the last to have the same size.
  const write = async (bytes: Uint8Array) => {
    offset += bytes.length;
    for (let at = 0; at < bytes.length;) {
      const take = Math.min(PART - used, bytes.length - at);
      buffer.set(bytes.subarray(at, at + take), used);
      used += take; at += take;
      if (used === PART) { parts.push(await upload.uploadPart(parts.length + 1, buffer)); buffer = new Uint8Array(PART); used = 0; }
    }
  };

  return {
    get bytes() { return offset; },
    get entries() { return directory.length; },
    async add(name: string, content: Uint8Array | string) {
      const raw = typeof content === "string" ? new TextEncoder().encode(content) : content;
      const label = new TextEncoder().encode(name), packed = await deflate(raw), crc = crc32(raw), at = offset;
      // version 20, UTF-8 names, deflate, fixed DOS date 1980-01-01.
      const common: Array<[number, 2 | 4]> = [[20, 2], [0x0800, 2], [8, 2], [0, 2], [33, 2], [crc, 4], [packed.length, 4], [raw.length, 4], [label.length, 2], [0, 2]];
      await write(record([[0x04034b50, 4], ...common]));
      await write(label);
      await write(packed);
      const head = record([[0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]]);
      const entry = new Uint8Array(head.length + label.length);
      entry.set(head); entry.set(label, head.length);
      directory.push(entry);
    },
    async finish() {
      const start = offset;
      for (const entry of directory) await write(entry);
      await write(record([[0x06054b50, 4], [0, 2], [0, 2], [directory.length, 2], [directory.length, 2], [offset - start, 4], [start, 4], [0, 2]]));
      if (used) parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, used)));
      await upload.complete(parts);
      return offset;
    },
    async abort() { await upload.abort().catch(() => {}); },
  };
}
