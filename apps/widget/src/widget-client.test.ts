import { describe, expect, it, vi } from "vitest";
import { WidgetClient } from "./widget-client";

describe("D12.M8 widget client", () => {
  it("gets a visitor token, renews it when expired, and shows each reply once", async () => {
    const calls: string[] = [];
    let expired = true;
    const lines: Array<{ id: string; role: "user" | "assistant"; text: string }> = [];
    const request = (async (url: string, init: RequestInit) => {
      const path = String(url).split("/v1/widget/wid_1/")[1]!;
      calls.push(`${init.method ?? "GET"} ${path}`);
      if (path === "session") return Response.json({ token: "t" });
      if (init.method === "POST") {
        if (expired) { expired = false; return new Response("{}", { status: 401 }); }
        lines.push({ id: "in-1", role: "user", text: "hi" }, { id: "out-1", role: "assistant", text: "hello" });
        return new Response("{}", { status: 202 });
      }
      return Response.json({ messages: lines, held: false });
    }) as unknown as typeof fetch;
    const client = new WidgetClient("https://api.example", "wid_1", "key", request);
    await client.send("m_12345678", "hi");
    expect(calls).toEqual(["POST session", "POST messages", "POST session", "POST messages"]);
    const shown = new Set(["m_12345678"]);
    expect((await client.poll(shown)).added).toEqual([{ id: "out-1", role: "assistant", content: "hello" }]);
    expect((await client.poll(shown)).added).toEqual([]);
  });
});

describe("D12.M8 widget client bot check", () => {
  it("shows the check when asked and sends its answer to get the token", async () => {
    vi.stubGlobal("location", { origin: "https://shop.example.com" });
    const sent: string[] = [];
    const request = (async (url: string, init: RequestInit) => {
      if (!String(url).endsWith("/session")) return Response.json({ messages: [], held: false });
      sent.push(String(init.body ?? ""));
      return init.body ? Response.json({ token: "t" }) : Response.json({ error_code: "challenge_required" }, { status: 403 });
    }) as unknown as typeof fetch;
    const frames: string[] = [];
    const client = new WidgetClient("https://api.example", "wid_1", "key", request, async (url) => { frames.push(url); return "passed"; });
    await client.send("m_12345678", "hi").catch(() => undefined);
    expect(frames).toEqual(["https://api.example/v1/widget/wid_1/challenge?origin=https%3A%2F%2Fshop.example.com"]);
    expect(sent).toEqual(["", JSON.stringify({ turnstile: "passed" })]);
    vi.unstubAllGlobals();
  });

  it("shows one check when a send and the background refresh need a token at once", async () => {
    vi.stubGlobal("location", { origin: "https://shop.example.com" });
    const request = (async (url: string, init: RequestInit) => {
      if (!String(url).endsWith("/session")) return Response.json({ messages: [], held: false });
      return init.body ? Response.json({ token: "t" }) : Response.json({ error_code: "challenge_required" }, { status: 403 });
    }) as unknown as typeof fetch;
    let frames = 0, pass: (token: string) => void = () => undefined;
    const client = new WidgetClient("https://api.example", "wid_2", "key2", request, () => { frames++; return new Promise((resolve) => { pass = resolve; }); });
    const both = Promise.all([client.send("m_12345678", "hi"), client.poll(new Set())]);
    await vi.waitFor(() => expect(frames).toBe(1));
    pass("passed");
    await both;
    expect(frames).toBe(1);
    vi.unstubAllGlobals();
  });
});

describe("D12.M8 widget client stream", () => {
  it("reads replies from a stream split across chunks and stops at the reply", async () => {
    const event = `data: ${JSON.stringify({ messages: [{ id: "out-1", role: "assistant", text: "hello" }] })}\n\n`;
    const parts = [": waiting\n\n", event.slice(0, 20), event.slice(20), "data: never read\n\n"];
    let cancelled = false;
    const request = (async (url: string) => String(url).endsWith("/session") ? Response.json({ token: "t" })
      : new Response(new ReadableStream({
        pull(controller) { const part = parts.shift(); if (part) controller.enqueue(new TextEncoder().encode(part)); else controller.close(); },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }))) as unknown as typeof fetch;
    const seen: string[] = [];
    await new WidgetClient("https://api.example", "wid_1", "key", request)
      .stream(new Set(["m_1"]), (update) => { seen.push(...update.added.map((line) => line.content)); return update.replied; });
    expect(seen).toEqual(["hello"]);
    expect(cancelled).toBe(true);
  });
});

