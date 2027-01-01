import { describe, expect, it } from "vitest";
import { ScriptToolSurface } from "./tool-surface.js";
import { workerOperations } from "./worker-operations.js";
import type { ScriptEngineEnv } from "./types.js";

const env = () => ({ spaceId: "s", tenantId: "t", agentId: "a", scriptsBucket: {} }) as unknown as ScriptEngineEnv;
const groups = ["web-search", "assistant-mail", "code-exec"];
const surface = (...tools: string[]) => new ScriptToolSurface(env(), groups, { narrowed: { groups, operations: workerOperations(tools) } });

describe("a one-off worker's tools", () => {
  it("keeps what was named, what it needs, and the shell", () => {
    const has = surface("mail.read").availableOperations();
    expect(has).toEqual(expect.arrayContaining(["mail.read", "mail.inbox", "mail.identity", "Bash"]));
    for (const name of ["mail.send", "mail.draft", "search", "fetch_page"]) expect(has).not.toContain(name);
  });

  it("refuses the rest however it is asked for, including through the shell", async () => {
    const tools = surface("search");
    for (const name of ["mail.send", "download_file"])
      expect(await tools.run(name, {})).toMatchObject({ ok: false, error: expect.stringContaining("not_given_to_this_worker") });
    const shell = await tools.run("Bash", { commands: `naelao op mail.send --params '{"to":"a@example.com"}'` });
    expect(JSON.stringify(shell)).toContain("not_given_to_this_worker");
  });

  it("starts only a workflow that uses what the worker was given", async () => {
    const stored: Record<string, string[]> = { "read-only": ["search"], sender: ["search", "mail.send"] };
    const scriptsBucket = { get: async (key: string) => {
      const name = Object.keys(stored).find((item) => key.endsWith(`/${item}/SCRIPT.md`));
      const body = name ? JSON.stringify({ code_capabilities: stored[name] }) : undefined;
      return body ? { size: body.length, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer, body: new Response(body).body } : null;
    } };
    const groupsWithWorkflow = [...groups, "dynamic-workflow"];
    const tools = new ScriptToolSurface({ ...env(), scriptsBucket } as unknown as ScriptEngineEnv, groupsWithWorkflow,
      { narrowed: { groups: groupsWithWorkflow, operations: workerOperations(["search", "workflow.run"]) } });
    const run = async (params: Record<string, unknown>) => (await tools.run("workflow.run", params)).error ?? "";
    expect(await run({ name: "sender" })).toContain("the workflow uses mail.send");
    expect(await run({ name: "missing" })).toContain("cannot be read");
    expect(await run({ name: "read-only", installation_id: "x" })).toContain("installed extension");
    expect(await run({ name: "read-only" })).not.toContain("not_given_to_this_worker");
  });

  it("keeps all of a group named as a whole, and leaves other workers alone", () => {
    expect(surface("assistant-mail").availableOperations()).toContain("mail.send");
    expect(new ScriptToolSurface(env(), groups).availableOperations()).toContain("mail.send");
  });
});
