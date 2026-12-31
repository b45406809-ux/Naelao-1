// Reads chosen files out of a zip in the browser, with a cap on what they unpack to. No zip64: an export that large
// is unzipped by hand and its JSON files chosen instead.

export interface ExportFile { name: string; text: string }

async function inflate(data: Blob, method: number, budget: number): Promise<{ text: string; bytes: number }> {
  if (method !== 0 && method !== 8) throw new Error("This zip uses a compression we can't read. Unzip it and choose the JSON files.");
  const stream = method === 8 ? data.stream().pipeThrough(new DecompressionStream("deflate-raw")) : data.stream();
  const reader = stream.getReader(), decoder = new TextDecoder(), parts: string[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > budget) { await reader.cancel(); throw new Error("This export is too large to read here."); }
    parts.push(decoder.decode(value, { stream: true }));
  }
  parts.push(decoder.decode());
  return { text: parts.join(""), bytes };
}

export async function unzip(zip: Blob, wanted: (name: string) => boolean, maxBytes: number): Promise<ExportFile[]> {
  const notZip = () => new Error("That is not a zip file we can read.");
  const tailStart = Math.max(0, zip.size - 65_557);
  const tail = new DataView(await zip.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw notZip();
  const count = tail.getUint16(end + 10, true), size = tail.getUint32(end + 12, true), offset = tail.getUint32(end + 16, true);
  if (offset + size > zip.size) throw notZip();
  const directory = new DataView(await zip.slice(offset, offset + size).arrayBuffer());
  const files: ExportFile[] = [];
  let at = 0, budget = maxBytes;
  for (let index = 0; index < count && at + 46 <= directory.byteLength; index++) {
    if (directory.getUint32(at, true) !== 0x02014b50) throw notZip();
    const method = directory.getUint16(at + 10, true), packed = directory.getUint32(at + 20, true), nameLength = directory.getUint16(at + 28, true);
    const skip = directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true), local = directory.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(directory.buffer, at + 46, nameLength));
    at += 46 + nameLength + skip;
    if (!wanted(name)) continue;
    const header = new DataView(await zip.slice(local, local + 30).arrayBuffer());
    if (header.byteLength < 30 || header.getUint32(0, true) !== 0x04034b50) throw notZip();
    const start = local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    const out = await inflate(zip.slice(start, start + packed), method, budget);
    budget -= out.bytes;
    files.push({ name, text: out.text });
  }
  return files;
}
