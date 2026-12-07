import { describe, expect, it } from "vitest";
import { parseUniversalStream, partialJsonString } from "./ai-client";

function sse(frames: unknown[], headers: Record<string, string> = {}): Response {
  const body = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "content-type": "text/event-stream", ...headers } });
}
const tc = (args: string, name?: string) => ({ choices: [{ delta: { tool_calls: [{ index: 0, function: { ...(name ? { name } : {}), arguments: args } }] } }] });

describe("partialJsonString", () => {
  const json = '{"text":"He said \\"hi\\" \\u00e9 \\ud83d\\ude00 done","x":1}';
  it("never yields more than the final value, at every split point", () => {
    const final = JSON.parse(json).text as string;
    let prev = 0;
    for (let i = 1; i <= json.length; i++) {
      const got = partialJsonString(json.slice(0, i), "text");
      if (got === undefined) continue;
      // Only a trailing lone surrogate may differ from a prefix of the final text.
      const clean = got.replace(/[\ud800-\udbff]$/, "");
      expect(final.startsWith(clean)).toBe(true);
      expect(clean.length).toBeGreaterThanOrEqual(prev);
      prev = clean.length;
    }
    expect(partialJsonString(json, "text")).toBe(final);
  });
  it("distinguishes not-started from empty", () => {
    expect(partialJsonString('{"te', "text")).toBeUndefined();
    expect(partialJsonString('{"text":"', "text")).toBe("");
  });
});

describe("parseUniversalStream with a fake streaming model", () => {
  it("emits growing answer text and returns usage for billing", async () => {
    const seen: string[] = [];
    const resp = sse([
      tc("", "answer"),
      tc('{"text":"Hel'),
      tc('lo \\"wor'),
      tc('ld\\u00e9"}'),
      { choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } },
    ]);
    const out = await parseUniversalStream(resp, (p) => {
      if (p.toolName === "answer") seen.push(partialJsonString(p.toolArguments, "text") ?? "");
    });
    expect(seen.filter(Boolean)).toEqual(["Hel", 'Hello "wor', 'Hello "worldé']);
    expect(out.usage).toEqual({ input_tokens: 11, output_tokens: 7 });
    expect(out.toolCall?.name).toBe("answer");
    expect(JSON.stringify(out.toolCall)).toContain("world");
  });

  it("preserves a multibyte value when the network splits its UTF-8 bytes mid-character and tolerates a missing DONE frame", async () => {
    const wire = `data: ${JSON.stringify({ choices: [{ delta: { content: "café 🙂" } }] })}\n\n`;
    const bytes = new TextEncoder().encode(wire);
    const marker = new TextEncoder().encode("🙂");
    let split = -1;
    for (let i = 0; i <= bytes.length - marker.length; i++) {
      if (marker.every((value, offset) => bytes[i + offset] === value)) { split = i + 2; break; }
    }
    expect(split).toBeGreaterThan(0);
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes.slice(0, split)); controller.enqueue(bytes.slice(split)); controller.close(); },
    }), { headers: { "content-type": "text/event-stream" } });

    await expect(parseUniversalStream(response)).resolves.toMatchObject({ text: "café 🙂" });
  });

  it("normalizes valid JSON mislabeled as an SSE response", async () => {
    const response = new Response(JSON.stringify({ choices: [{ message: { content: "json answer" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }), {
      headers: { "content-type": "text/event-stream" },
    });
    await expect(parseUniversalStream(response)).resolves.toMatchObject({ text: "json answer", usage: { input_tokens: 3, output_tokens: 2 } });
  });

  it("surfaces an error frame after partial output", async () => {
    const response = sse([
      { choices: [{ delta: { content: "partial" } }] },
      { error: { message: "upstream disconnected" } },
    ]);
    await expect(parseUniversalStream(response)).resolves.toMatchObject({ text: "partial", error: "upstream disconnected" });
  });

  it("rejects an SSE stream larger than 16 MiB", async () => {
    const overLimit = 16 * 1024 * 1024 + 1;
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024);
        for (let written = 0; written < overLimit; written += chunk.length) controller.enqueue(chunk.slice(0, Math.min(chunk.length, overLimit - written)));
        controller.close();
      },
    }), { headers: { "content-type": "text/event-stream" } });
    await expect(parseUniversalStream(response)).rejects.toThrow("provider_response_too_large");
  });
});

describe("parseUniversalStream with parallel tool calls", () => {
  const at = (index: number, args: string, name?: string) => ({ choices: [{ delta: { tool_calls: [{ index, function: { ...(name ? { name } : {}), arguments: args } }] } }] });
  it("keeps the first call's arguments and folds same-tool paths into `paths`", async () => {
    const out = await parseUniversalStream(sse([
      at(0, "", "Read"), at(0, '{"path":"sales.csv",'), at(0, '"doing":"read"}'),
      at(1, "", "Read"), at(1, '{"path":"summary.json"}'),
    ]));
    expect(out.toolCall).toEqual({ name: "Read", arguments: { path: "sales.csv", doing: "read", paths: ["sales.csv", "summary.json"] } });
  });
  it("ignores a parallel call to a different tool instead of corrupting the first", async () => {
    const out = await parseUniversalStream(sse([at(0, '{"pattern":"*"}', "Glob"), at(1, '{"path":"a"}', "Read")]));
    expect(out.toolCall).toEqual({ name: "Glob", arguments: { pattern: "*" } });
  });
});

describe("streamed OpenRouter reasoning context", () => {
  it("reassembles reasoning_details deltas without exposing them as answer text", async () => {
    const argumentsJson = JSON.stringify({ command: "true" });
    const out = await parseUniversalStream(sse([
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "Plan the ", id: "r1", index: 0 }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "next action.", id: "r1", index: 0 }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "Bash", arguments: argumentsJson } }] } }] },
    ]));
    expect(out.assistantMessage).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call-1", type: "function", function: { name: "Bash", arguments: argumentsJson } }],
      reasoning_details: [{ type: "reasoning.text", text: "Plan the next action.", id: "r1", index: 0 }],
    });
    expect(out.text).toBe("");
  });

  it("reassembles reasoning detail fragments when the optional index is absent", async () => {
    const out = await parseUniversalStream(sse([
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "First ", id: "reasoning-1" }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "second.", id: "reasoning-1" }] } }] },
    ]));
    expect(out.assistantMessage?.reasoning_details).toEqual([
      { type: "reasoning.text", text: "First second.", id: "reasoning-1" },
    ]);
  });

  it("orders out-of-order indexed reasoning details by their provider index", async () => {
    const out = await parseUniversalStream(sse([
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "second", id: "r1", index: 1 }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "first", id: "r0", index: 0 }] } }] },
    ]));
    expect(out.assistantMessage?.reasoning_details).toEqual([
      { type: "reasoning.text", text: "first", id: "r0", index: 0 },
      { type: "reasoning.text", text: "second", id: "r1", index: 1 },
    ]);
  });

  it("does not merge distinct unindexed blocks at the same within-delta position", async () => {
    const out = await parseUniversalStream(sse([
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "block A" }] } }] },
      { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "block B" }] } }] },
    ]));
    expect(out.assistantMessage?.reasoning_details).toEqual([
      { type: "reasoning.text", text: "block A" },
      { type: "reasoning.text", text: "block B" },
    ]);
  });
});

describe("provider cost accounting", () => {
  it("keeps OpenRouter's reported usage.cost beside the tokens", async () => {
    const out = await parseUniversalStream(sse([tc('{"text":"hi"}', "answer"), { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 700 }, cost: 0.000116 } }]));
    expect(out.usage).toEqual({ input_tokens: 1000, output_tokens: 10, cached_input_tokens: 700, cost_usd: 0.000116 });
  });
  it("omits a missing or nonsensical cost", async () => {
    const out = await parseUniversalStream(sse([tc('{"text":"hi"}', "answer"), { choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, cost: -1 } }]));
    expect(out.usage).toEqual({ input_tokens: 5, output_tokens: 1 });
  });

  it("retains the OpenRouter generation id from the response header when cost is missing", async () => {
    const out = await parseUniversalStream(sse([
      tc('{"text":"hi"}', "answer"),
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } },
    ], { "x-generation-id": "gen-missing-cost-1" }));
    expect(out.usage).toEqual({ input_tokens: 100, output_tokens: 10, generation_id: "gen-missing-cost-1" });
  });
});
