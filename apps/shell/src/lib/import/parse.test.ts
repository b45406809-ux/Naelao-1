import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseExportFiles, readExport, splitMemory } from "./parse";

/** A small zip, written by hand so the reader is checked against the format itself. */
function zip(files: Record<string, string>, deflate = true): Blob {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflate ? deflateRawSync(raw) : raw, n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(deflate ? 8 : 0, 8); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(deflate ? 8 : 0, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(offset, 42);
    local.push(head, n, data); central.push(entry, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return new Blob([Buffer.concat([...local, dir, end])]);
}

const node = (id: string, parent: string | null, role: string, text: string, extra: Record<string, unknown> = {}) => ({
  id, parent, children: [], message: { id, author: { role }, create_time: 1_700_000_000, content: { content_type: "text", parts: [text] }, recipient: "all", metadata: {}, ...extra },
});
const chatgpt = [{
  conversation_id: "c1", title: "Bread", create_time: 1_700_000_000, update_time: 1_700_000_500, current_node: "a2",
  mapping: {
    root: { id: "root", parent: null, children: ["sys"] },
    sys: node("sys", "root", "system", "You are ChatGPT"),
    u1: node("u1", "sys", "user", "How long to proof?"),
    a1: node("a1", "u1", "assistant", "Discarded answer"),
    hidden: node("hidden", "u1", "user", "profile", { metadata: { is_visually_hidden_from_conversation: true } }),
    call: node("call", "hidden", "assistant", "search()", { recipient: "web" }),
    tool: node("tool", "call", "tool", "results"),
    think: node("think", "tool", "assistant", "x", { content: { content_type: "thoughts", thoughts: [] } }),
    a2: node("a2", "think", "assistant", "About an hour."),
  },
}];
const claude = [{
  uuid: "k1", name: "Van", created_at: "2026-01-02T10:00:00Z", updated_at: "2026-01-02T10:05:00Z",
  chat_messages: [
    { uuid: "m1", sender: "human", created_at: "2026-01-02T10:00:00Z", content: [{ type: "text", text: "Which van?" }], files: [{ file_name: "vans.pdf" }] },
    { uuid: "m2", sender: "assistant", created_at: "2026-01-02T10:01:00Z", content: [{ type: "thinking", thinking: "secret" }, { type: "tool_use", name: "x", input: {} }, { type: "text", text: "The small one." }] },
    { uuid: "m3", sender: "human", created_at: "2026-01-02T10:02:00Z", text: "Thanks", content: [] },
  ],
}, { uuid: "k2", name: "", chat_messages: [] }];
const memories = [{ account_uuid: "a", conversations_memory: "**Work**\n\n- Runs a bakery\n- Closed on Mondays", project_memories: { p1: "Likes short quotes" } }];

describe("export files", () => {
  it("follows the shown branch of a ChatGPT mapping tree and drops system, tool, hidden and thinking nodes", () => {
    const out = parseExportFiles([{ name: "conversations.json", text: JSON.stringify(chatgpt) }]);
    expect(out.conversations).toHaveLength(1);
    expect(out.conversations[0]).toMatchObject({ source: "chatgpt", external_id: "c1", title: "Bread", updated_at: "2023-11-14T22:21:40.000Z" });
    expect(out.conversations[0]!.messages.map((m) => [m.id, m.role, m.content])).toEqual([["u1", "user", "How long to proof?"], ["a2", "assistant", "About an hour."]]);
  });

  it("survives a cycle, a missing current_node and junk", () => {
    const loop = [{ id: "c2", mapping: { a: node("a", "b", "user", "one"), b: node("b", "a", "assistant", "two") } }, null, 7, { id: "c3", mapping: "no" }];
    const out = parseExportFiles([{ name: "conversations-001.json", text: JSON.stringify(loop) }]);
    expect(out.conversations.map((c) => c.messages.length)).toEqual([2]);
    expect(() => parseExportFiles([{ name: "conversations.json", text: "{nope" }])).toThrow(/could not be read/i);
  });

  it("reads Claude chats, attachment names, memory and project names", () => {
    const out = parseExportFiles([
      { name: "conversations.json", text: JSON.stringify(claude) },
      { name: "memories.json", text: JSON.stringify(memories) },
      { name: "projects.json", text: JSON.stringify([{ uuid: "p1", name: "Quotes" }]) },
    ]);
    expect(out.conversations).toHaveLength(1);
    expect(out.conversations[0]!.messages.map((m) => m.content)).toEqual(["Which van?\n[Attached file: vans.pdf]", "The small one.", "Thanks"]);
    expect(out.memories).toEqual([
      { source: "claude", label: "Work", content: "Runs a bakery" },
      { source: "claude", label: "Work", content: "Closed on Mondays" },
      { source: "claude", label: "Quotes", content: "Likes short quotes" },
    ]);
  });

  it("cuts long memory into pieces", () => {
    const pieces = splitMemory("word ".repeat(1000), "About you");
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((p) => p.content.length <= 2000)).toBe(true);
  });
});

describe("export zip", () => {
  it("reads only the files it knows, deflated or stored", async () => {
    for (const deflate of [true, false]) {
      const out = await readExport(zip({ "conversations.json": JSON.stringify(chatgpt), "chat.html": "<script>", "user.json": "{" }, deflate), "export.zip");
      expect(out.conversations).toHaveLength(1);
    }
  });
  it("takes a bare conversations.json and refuses what it cannot use", async () => {
    expect((await readExport(new Blob([JSON.stringify(claude)]), "conversations.json")).conversations).toHaveLength(1);
    await expect(readExport(zip({ "a.txt": "x" }), "x.zip")).rejects.toThrow(/no chats/i);
    await expect(readExport(new Blob(["junk"]), "x.zip")).rejects.toThrow(/zip/i);
  });
  it("stops a file that unpacks past the limit", async () => {
    await expect(readExport(zip({ "conversations.json": " ".repeat(5000) }), "x.zip", 1000)).rejects.toThrow(/too large/i);
  });
});
