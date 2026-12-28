import { describe, expect, it } from "vitest";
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
