import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildChannelGuestHarness, compileDynamicCode } from "./dynamic-code";
import { loadTypeScriptCompiler } from "./typescript-runtime";

describe("on-demand code compiler", () => {
  it("loads the compiler lazily and restores temporary runtime globals", async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "__filename");
    const compiler = await loadTypeScriptCompiler();
    expect(compiler.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Object.getOwnPropertyDescriptor(globalThis, "__filename")).toEqual(previous);
  });

  it("transforms a bounded TypeScript run export to cached JavaScript", async () => {
    const source = "export async function run(args: { n: number }) { return { value: args.n + 1 }; }";
    const first = await compileDynamicCode(source);
    const second = await compileDynamicCode(source);
    expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(first.javascript).toContain("async function run(args)");
    expect(first).toBe(second);
  });

  it("rejects ambient imports and missing run exports", async () => {
    await expect(compileDynamicCode('import fs from "node:fs"; export function run() { return fs; }'))
      .rejects.toThrow("code_dependency_not_declared");
    await expect(compileDynamicCode("export function other() { return 1; }"))
      .rejects.toThrow("code_run_export_required");
  });

  it("only creates the bounded channel session API when the host provides an approved session grant", () => {
    const harness = buildChannelGuestHarness(8192);
    expect(harness).toContain("channel.session ?");
    expect(harness).toContain("channel_session_write_limit");
    expect(harness).toContain("channel_session_size_limit");
    expect(harness).toContain("sessionUpdate:sessionUpdates[0]");
    expect(harness).toContain("channel.sessions ?");
    expect(harness).toContain("namedSessionUpdates");
    expect(harness).toContain("channel_session_count_limit");
    expect(harness).toContain("channel.settings ?");
    expect(harness).toContain("values:freeze({...channel.settings.values})");
    expect(harness).toContain("channel_answer_attachments_invalid");
    expect(harness).toContain("attachmentIds:[...attachmentIds]");
  });
  it("lets a channel handler save one row of declared fields only", async () => {
    const harness = buildChannelGuestHarness(8192).replace(/^import .*$/gm, "").replace("export default", "return");
    const load = new Function("run", "encode", "parse", "freeze", "jsonResponse", "byteLength", harness) as (...args: unknown[]) => { fetch(request: Request): Promise<Response> };
    const invoke = async (run: (ctx: any) => Promise<unknown>, saves: unknown = { fields: ["title"] }) => (await load((_args: unknown, ctx: unknown) => run(ctx), JSON.stringify, JSON.parse,
      Object.freeze, Response.json, (text: string) => new TextEncoder().encode(text).byteLength)
      .fetch(new Request("http://script/run", { method: "POST", body: JSON.stringify({ args: {}, channel: { provider: "telegram", event: {}, conversation: { id: "c" }, ...(saves ? { saves } : {}) } }) }))).json() as Record<string, unknown>;
    expect(await invoke(ctx => ctx.channel.save({ title: "Help" }))).toMatchObject({ ok: true, saves: [{ title: "Help" }] });
    expect(await invoke(ctx => ctx.channel.save({ title: "Help", other: 1 }))).toMatchObject({ ok: false, error: "channel_save_invalid" });
    expect(await invoke(async ctx => { await ctx.channel.save({ title: "a" }); await ctx.channel.save({ title: "b" }); })).toMatchObject({ ok: false, error: "channel_save_limit" });
    expect(await invoke(ctx => ctx.channel.save({ title: "Help" }), null)).toMatchObject({ ok: false, error: "channel_save_unavailable" });
  });
  it("compiles the published mentor channel starter script", async () => {
    const source = readFileSync(new URL("../../../../packages/agent-sdk/examples/trading-mentor-channel/student-answer.ts", import.meta.url), "utf8");
    const compiled = await compileDynamicCode(source);
    expect(compiled.javascript).toContain("ctx.channel.answer");
  });
});
