// P30.04: every operation that sends, pays, changes or deletes leaves an entry, before and after.
import { describe, expect, it, vi } from "vitest";
import { actionAuditWriter, auditGate, auditedRun, auditedShellEgress, auditedWorkflowWrite, isAuditedAction, type ActionAuditEntry } from "./action-audit.js";
import { ScriptToolSurface } from "./tool-surface.js";
import type { ScriptEngineEnv, ScriptRunResult } from "./types.js";

const ok = (value: unknown = null): ScriptRunResult => ({ ok: true, data: value, tier: 1, duration_ms: 0, tokens_used: 0 } as ScriptRunResult);
function setup(fail = false) {
  const entries: ActionAuditEntry[] = [];
  const env = { tenantId: "t1", spaceId: "s1", agentId: "bot-1",
    auditAction: async (entry: ActionAuditEntry) => { if (fail) throw new Error("db down"); entries.push(entry); } } as unknown as ScriptEngineEnv;
  return { env, entries };
}

describe("P30.04 what is logged", () => {
  it.each(["mail.send", "mail.reply", "mail.delete", "phone.send", "phone.call", "mcp.call", "delete_file", "memory.forget",
    "browser.click", "browser.type", "browser.select", "browser.press", "Bash.network", "Bash.platform_commands", "a_stored_script", "some.new_tool"])(
    "logs %s", (name) => expect(isAuditedAction(name)).toBe(true));

  it.each(["mail.read", "mail.inbox", "Read", "Grep", "search", "fetch_page", "Bash", "Edit", "Write", "plan.status", "agent.send", "lock.acquire", "browser.observe", "Delegate"])(
    "leaves %s out", (name) => expect(isAuditedAction(name)).toBe(false));

  it("writes before the action and again with the result, never its input", async () => {
    const { env, entries } = setup();
    let written = 0;
    await auditedRun(env, "mail.send", { to: "x@example.com", body: "private words" }, async () => { written = entries.length; return ok(); });
    expect(written).toBe(1);
    expect(entries.map((entry) => entry.outcome)).toEqual(["started", "done"]);
    expect(entries[0]!.attempt).toBe(entries[1]!.attempt);
    expect(JSON.stringify(entries)).not.toMatch(/example\.com|private words/);
  });

  it("does nothing when the first entry cannot be written", async () => {
    const { env } = setup(true);
    const action = vi.fn(async () => ok());
    const result = await auditedRun(env, "mail.send", {}, action);
    expect(action).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/^audit_log_unavailable/) });
  });

  it("records failures, refusals and errors", async () => {
    const { env, entries } = setup();
    await auditedRun(env, "mail.send", {}, async () => ({ ...ok(), ok: false, error: "mail_bounced" }));
    await auditedRun(env, "mail.send", {}, async () => ({ ...ok(), ok: false, error: "role_firewall_denied: no" }));
    await expect(auditedRun(env, "mail.send", {}, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(entries.filter((entry) => entry.outcome !== "started").map((entry) => entry.outcome)).toEqual(["failed", "refused", "failed"]);
  });

  it("logs what the approval gate stopped or parked", async () => {
    const { env, entries } = setup();
    await auditGate(env, "mail.send", {}, "denied");
    await auditGate(env, "mail.send", {}, "pending");
    await auditGate(env, "mail.read", {}, "denied");
    expect(entries.map((entry) => entry.outcome)).toEqual(["refused", "waiting"]);
  });

  it("stores who acted, for whom and whether it is private", async () => {
    const bound: unknown[][] = [];
    const db = { prepare: () => ({ bind: (...values: unknown[]) => { bound.push(values); return { run: async () => ({}) }; } }) } as unknown as D1Database;
    const env = { tenantId: "t1", spaceId: "s1", agentId: "bot-1", userId: "ann", runId: "r1" } as ScriptEngineEnv;
    await actionAuditWriter(db)({ attempt: "a1", action: "mail.send", outcome: "started" }, env);
    await actionAuditWriter(db)({ attempt: "a1", action: "mail.send", outcome: "done" }, { ...env, sharedChat: true });
    const metadata = bound.map((values) => JSON.parse(values[7] as string));
    expect(metadata[0]).toMatchObject({ action: "mail.send", space_id: "s1", run_id: "r1", for_user: "ann", private_to: "ann", outcome: "started" });
    expect(metadata[1].private_to).toBeUndefined();
  });
});

describe("P30.04 one door", () => {
  it("logs an operation run through the tool surface, and not a read", async () => {
    const { env, entries } = setup();
    const surface = new ScriptToolSurface(env, []);
    await surface.run("some_stored_script", {}).catch(() => undefined);
    expect(entries.map((entry) => entry.outcome)).toEqual(["started", "failed"]);
    entries.length = 0;
    await surface.run("Read", { file_path: "/a" }).catch(() => undefined);
    expect(entries).toEqual([]);
  });
});

describe("P30.04 sends from the shell", () => {
  it("logs a POST by its host only, not a GET, and sends nothing it cannot record", async () => {
    const { env, entries } = setup();
    const send = vi.fn(async () => new Response("ok"));
    await auditedShellEgress(env, send)(new Request("https://api.example.test/pay?token=abc", { method: "POST", body: "amount=5" }));
    await auditedShellEgress(env, send)(new Request("https://api.example.test/a"));
    expect(entries.map((entry) => [entry.action, entry.target, entry.outcome])).toEqual([["Bash.network", "api.example.test", "started"], ["Bash.network", "api.example.test", "done"]]);
    expect(JSON.stringify(entries)).not.toMatch(/abc|amount/);
    send.mockClear();
    await expect(auditedShellEgress(setup(true).env, send)(new Request("https://api.example.test/pay", { method: "POST" }))).rejects.toThrow("audit_log_unavailable");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("workflow and extension writes (P30.04)", () => {
  const from = {} as never;
  const collect = () => {
    const seen: string[] = [];
    return { seen, write: async (entry: { action: string; outcome: string; target?: string }) => { seen.push(`${entry.action} ${entry.target ?? ""} ${entry.outcome}`); } };
  };
  it("logs a write before and after, and leaves reads and tool operations to others", async () => {
    const { seen, write } = collect();
    await auditedWorkflowWrite(write, from, "extension.resource.objects", { requirement_id: "files", operation: "put" }, async () => new Response("ok"));
    await auditedWorkflowWrite(write, from, "group.post", { content: "secret words" }, async () => new Response("no", { status: 403 }));
    await auditedWorkflowWrite(write, from, "extension.resource.objects", { requirement_id: "files", operation: "get" }, async () => new Response("ok"));
    await auditedWorkflowWrite(write, from, "mcp.call", {}, async () => new Response("ok"));
    expect(seen).toEqual(["extension.resource.objects files/put started", "extension.resource.objects files/put done", "group.post  started", "group.post  refused"]);
  });
  it("does not write anything when the first entry cannot be recorded", async () => {
    let ran = false;
    const response = await auditedWorkflowWrite(async () => { throw new Error("down"); }, from, "extension.gadget.delete", {}, async () => { ran = true; return new Response("ok"); });
    expect([response.status, ran]).toEqual([503, false]);
  });
});
