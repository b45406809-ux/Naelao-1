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

  it("keeps all of a group named as a whole, and leaves other workers alone", () => {
    expect(surface("assistant-mail").availableOperations()).toContain("mail.send");
    expect(new ScriptToolSurface(env(), groups).availableOperations()).toContain("mail.send");
  });
});
