import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canonicalExtensionManifestForPublisher, generateExtensionPublisherKeyPair, verifyExtensionPublisherRelease,
} from "@naelao/agent-sdk";
import { checkProjectExtension, signProjectExtension } from "../src/install.js";
import { runWorkflowOffline } from "../src/offline.js";
import { compileWorkflowPlan } from "../src/workflow.js";
import { execute } from "../examples/support-desk/chase.js";

const folder = join(__dirname, "../examples/support-desk");
const file = (name: string) => readFileSync(join(folder, name), "utf8");
const manifest = JSON.parse(file("manifest.json"));
const artifacts = { "./board.html": file("board.html"), "./chase.ts": file("chase.ts") };
const ticket = (id: number, hours_open: number, status = "open") => ({ id, title: `Ticket ${id}`, status, hours_open });

describe("support desk example", () => {
  it("passes the host's install rules and its signature verifies", async () => {
    const keys = await generateExtensionPublisherKeyPair();
    const body = await signProjectExtension({ manifest, artifacts, keys });
    expect(body).toMatchObject({ instanceKey: "default", manifest, artifacts });
    await expect(verifyExtensionPublisherRelease({
      publicKeyRaw: await crypto.subtle.exportKey("raw", keys.publicKey), signature: body.publisherSignature.signature,
      manifestJson: canonicalExtensionManifestForPublisher(manifest), artifacts,
    })).resolves.toBe(true);
  });

  it("names the rule a package breaks and says how to fix it", () => {
    const result = checkProjectExtension({ manifest: { ...manifest, capabilityRequirements: ["extension.project_canvas", "extension.gadget.read"] }, artifacts });
    expect(result).toMatchObject({ ok: false, problem: { code: "project_bundle_capability_declaration_mismatch" } });
    expect(result.ok === false && result.problem.hint).toBeTruthy();
    expect(checkProjectExtension({ manifest, artifacts: { "./board.html": artifacts["./board.html"] } }))
      .toMatchObject({ ok: false, problem: { code: "extension_artifacts_must_match_manifest" } });
    expect(checkProjectExtension({ manifest, artifacts: { ...artifacts, "./chase.ts": "x".repeat(262_145) } }))
      .toMatchObject({ ok: false, problem: { code: "extension_artifact_size_limit" } });
  });

  it("lets a screen ask for table reads and nothing else", () => {
    const edit = (canvas: object) => ({ ...manifest, bundle: { ...manifest.bundle, primitives: manifest.bundle.primitives.map((part: { kind: string }) => part.kind === "canvas" ? { ...part, ...canvas } : part) } });
    for (const canvas of [{ capabilityRequirements: ["extension.gadget.read", "extension.workflow"] }, { gadgetReads: [] }])
      expect(checkProjectExtension({ manifest: edit(canvas), artifacts })).toMatchObject({ ok: false });
  });

  it("lets a chat handler declare one table it saves into", () => {
    const schemaSql = "CREATE TABLE leads(id INTEGER PRIMARY KEY, contact TEXT, outside_content TEXT)";
    const input = (saves: object, capabilities = ["channel.invoke", "extension.channel.save", "extension.project_canvas"], sql = schemaSql, provider = "telegram") => ({
      manifest: { id: "ext_leads", type: "extension", declaredPermissions: [], capabilityRequirements: capabilities, daemons: [], commands: [], gadgets: [],
        bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_leads", version: "1.0.0",
          connections: [{ id: "chat", provider, required: true, purpose: "Answer customers" }],
          primitives: [
            { schemaVersion: "1.0", kind: "canvas", id: "board", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, layout: "CanvasMount", component: "./board.html", dynamicPage: false },
            { schemaVersion: "1.0", kind: "gadget", id: "book", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, scope: "PROJECT_BOUND", schemaSql: sql },
            { schemaVersion: "1.0", kind: "channel", id: "intake", version: "1.0.0", permissions: [], capabilityRequirements: [], lifecycle: {}, provider, connectionId: "chat",
              handlerScript: "./intake.ts", context: "channel_only", inboundEvents: ["message.received"], outboundEvents: ["message.reply"], saves },
          ] } }, artifacts: { "./intake.ts": "export async function run() {}", "./board.html": "<p></p>" } });
    const saves = { gadgetId: "book", table: "leads", fields: ["contact"] };
    const code = (value: Parameters<typeof checkProjectExtension>[0]) => { const result = checkProjectExtension(value); return result.ok ? "ok" : result.problem.code; };
    expect(code(input(saves))).toBe("ok");
    expect(code(input(saves, ["channel.invoke", "extension.project_canvas"]))).toBe("project_bundle_capability_declaration_mismatch");
    expect(code(input(saves, undefined, "CREATE TABLE leads(contact TEXT)"))).toBe("channel_saves_columns_missing");
    expect(code(input({ ...saves, gadgetId: "other" }))).toBe("channel_saves_target_invalid");
    expect(code(input({ ...saves, fields: ["outside_content"] }))).toContain("invalid_channel_save_fields");
    const withScreen = input(saves);
    withScreen.manifest.bundle.primitives.shift();
    delete (withScreen.artifacts as Record<string, string>)["./board.html"];
    expect(code(withScreen)).toBe("extension_gadget_canvas_required");
  });

  it("declares apps and the workflow that reads them together", () => {
    const apps = [{ id: "mail", app: "gmail", actions: ["GMAIL_FETCH_EMAILS"], purpose: "Find invoices", required: true }];
    const edit = (bundle: object, toolNames: string[], extra: string[] = []) => ({ ...manifest, capabilityRequirements: [...manifest.capabilityRequirements, ...extra],
      bundle: { ...manifest.bundle, ...bundle, primitives: manifest.bundle.primitives.map((part: { kind: string; toolNames: string[] }) => part.kind === "workflow" ? { ...part, toolNames: [...part.toolNames, ...toolNames] } : part) } });
    const code = (input: unknown) => { const result = checkProjectExtension({ manifest: input, artifacts }); return result.ok ? "ok" : result.problem.code; };
    expect(code(edit({ apps }, ["extension.app.call"], ["extension.apps.read"]))).toBe("ok");
    expect(code(edit({ apps }, ["extension.app.call"]))).toBe("project_bundle_capability_declaration_mismatch");
    expect(code(edit({ apps }, [], ["extension.apps.read"]))).toBe("extension_apps_and_workflow_must_match");
    expect(code(edit({ apps: [{ ...apps[0], actions: [] }] }, ["extension.app.call"], ["extension.apps.read"]))).toContain("invalid_bundle_app_actions");
  });

  it("lets a workflow ask to send, which waits for a person, even on a timer", () => {
    const apps = [{ id: "mail", app: "gmail", actions: [], changes: ["GMAIL_SEND_EMAIL"], purpose: "Chase invoices", required: true }];
    const edit = (bundle: object, toolNames: string[], extra: string[], schedule?: string) => ({ ...manifest, capabilityRequirements: [...manifest.capabilityRequirements, ...extra],
      bundle: { ...manifest.bundle, ...bundle, primitives: manifest.bundle.primitives.map((part: { kind: string; toolNames: string[] }) => part.kind === "workflow" ? { ...part, toolNames: [...part.toolNames, ...toolNames], ...(schedule ? { schedule } : {}) } : part) } });
    const code = (input: unknown) => { const result = checkProjectExtension({ manifest: input, artifacts }); return result.ok ? "ok" : result.problem.code; };
    expect(code(edit({ apps }, ["extension.app.request"], ["extension.apps.change"]))).toBe("ok");
    expect(code(edit({ apps }, ["extension.app.request"], ["extension.apps.change"], "0 9 * * *"))).toBe("ok");
    expect(code(edit({ apps }, ["extension.app.request"], []))).toBe("project_bundle_capability_declaration_mismatch");
    expect(code(edit({ apps }, ["extension.app.call"], ["extension.apps.change"]))).toBe("extension_apps_and_workflow_must_match");
    expect(code(edit({ apps: [{ ...apps[0], changes: [] }] }, ["extension.app.request"], ["extension.apps.change"]))).toContain("invalid_bundle_app_actions");
  });

  it("allows a timer only on a workflow that cannot send anything", () => {
    const edit = (workflow: object, capabilities: string[] = []) => ({ ...manifest, capabilityRequirements: [...manifest.capabilityRequirements, ...capabilities],
      bundle: { ...manifest.bundle, primitives: manifest.bundle.primitives.map((part: { kind: string }) => part.kind === "workflow" ? { ...part, ...workflow } : part) } });
    const code = (input: unknown) => { const result = checkProjectExtension({ manifest: input, artifacts }); return result.ok ? "ok" : result.problem.code; };
    expect(code(edit({ schedule: "0 * * * *" }))).toBe("ok");
    expect(code(edit({ schedule: "*/20 8-18 * * 1-5" }))).toBe("ok");
    expect(code(edit({ schedule: "* * * * *" }))).toBe("workflow_schedule_invalid");
    expect(code(edit({ schedule: "0,30 * * * *" }))).toBe("workflow_schedule_invalid");
    expect(code(edit({ schedule: "0 * * * *", toolNames: ["extension.gadget.list", "mcp.call"] }))).toBe("workflow_schedule_tools_not_allowed");
  });

  it("runs its workflow offline", async () => {
    const notified: unknown[] = [];
    const run = await runWorkflowOffline({ manifest, workflowId: "chase", execute,
      tables: { desk: { tickets: [ticket(1, 30), ticket(2, 2), ticket(3, 90, "closed")] } },
      tools: { "notify.owner": params => { notified.push(params); return "sent"; } } });
    expect(run.result).toEqual({ late: 1 });
    expect(notified).toEqual([{ event_id: "late-tickets", message: "1 support tickets have waited a day: Ticket 1" }]);
    expect(run.calls.map(call => call.operation)).toEqual(["extension.gadget.list", "notify.owner"]);
  });

  it("refuses offline what the host refuses", async () => {
    await expect(runWorkflowOffline({ manifest, workflowId: "chase",
      execute: (_step, ctx) => ctx.tools.call("key", "gmail.send", {}) })).rejects.toThrow("workflow_capability_denied");
    await expect(runWorkflowOffline({ manifest, workflowId: "chase",
      execute: (_step, ctx) => ctx.gadgets.insert("key", "desk", "tickets", {}) })).rejects.toThrow("workflow_capability_denied");
    await expect(runWorkflowOffline({ manifest, workflowId: "chase",
      execute: (_step, ctx) => ctx.gadgets.list("key", "desk", "secrets") })).rejects.toThrow("workflow_gadget_grant_missing");
    await expect(runWorkflowOffline({ manifest, workflowId: "chase", execute: async (_step, ctx) => {
      await ctx.gadgets.list("same", "desk", "tickets");
      return ctx.gadgets.list("same", "desk", "tickets", { limit: 1 });
    } })).rejects.toThrow("workflow_step_key_reused");
  });

  it("refuses a plan step field that would be silently ignored", () => {
    const step = { id: "a", operation: "notify.owner", args: {}, when: false };
    expect(() => compileWorkflowPlan({ schemaVersion: "1.0", steps: [step] } as never, ["notify.owner"])).toThrow("workflow_plan_step_unknown_field:when");
  });

  it("checks and packs from the command line", () => {
    const out = mkdtempSync(join(tmpdir(), "naelao-sdk-"));
    const cli = (...args: string[]) => execFileSync("node", [join(__dirname, "../bin/naelao-extension.mjs"), ...args], { encoding: "utf8" });
    expect(cli("check", folder)).toContain("OK");
    cli("keygen", join(out, "key.json"));
    cli("pack", folder, "--key", join(out, "key.json"), "--out", join(out, "install.json"));
    expect(JSON.parse(readFileSync(join(out, "install.json"), "utf8")).publisherSignature.signature).toBeTruthy();
    // The key file is never overwritten.
    expect(spawnSync("node", [join(__dirname, "../bin/naelao-extension.mjs"), "keygen", join(out, "key.json")]).status).toBe(1);
  });
});
