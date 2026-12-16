import { describe, expect, it, vi } from "vitest";
import { EgressDlpBlockError, EgressPolicyError, type SocketConnector } from "../../packages/security/src/index.js";
import { approvalSubjectForAction } from "../../workers/agents/src/script-engine/loop.js";
import { createShellEgress } from "../../workers/agents/src/script-engine/shell-egress.js";

// D14-04 shell curl through guardedFetch (purpose "shell") and the Bash.network gate.
// Spec: docs/specs/naelao-master-spec.md lines 5695-5696 (D14-04) and lines 5525-5535 (D14.M3.1).
// Evidence level: unit. The connector is a spy; no socket is opened and no DNS is queried.
const KEY = "sk-or-v1-" + "0123456789abcdef".repeat(4);

function spyConnector() {
  const connector = vi.fn<SocketConnector>(() => {
    throw new Error("socket must not open");
  });
  return connector as unknown as SocketConnector & ReturnType<typeof vi.fn>;
}

const subject = (commands: string) => approvalSubjectForAction("Bash", { commands }).name;

describe("D14-04 Bash.network gate", () => {
  it("gates curl commands that send a body or upload a file", () => {
    for (const command of [
      "curl -s -d 'x=1' https://api.example.net/",
      "curl --data-binary @file https://api.example.net/",
      "curl -X POST https://api.example.net/",
      "curl -F file=@a.txt https://api.example.net/",
      "curl -T out.bin https://api.example.net/up",
      "curl --json '{}' https://api.example.net/",
    ]) expect(subject(command), command).toBe("Bash.network");
  });

  it("does not gate a plain read", () => {
    expect(subject("curl -s https://endoflife.date/api/python.json | jq '.[0:3]'")).toBe("Bash");
  });
});

describe("D14-04 createShellEgress (guardedFetch, purpose shell)", () => {
  it("denies a body to a host the Space has not granted, before any socket or DNS", async () => {
    const connector = spyConnector();
    const dnsFetch = vi.fn() as unknown as typeof fetch;
    const egress = createShellEgress({ connector, dnsFetch, policy: { allowedHosts: [] } });
    await expect(egress(new Request("https://api.example.net/", { method: "POST", body: "x=1" }))).rejects.toBeInstanceOf(EgressPolicyError);
    expect(connector).not.toHaveBeenCalled();
    expect(dnsFetch).not.toHaveBeenCalled();
  });

  it("blocks an OpenRouter key in a granted host's body before any socket opens", async () => {
    const connector = spyConnector();
    const egress = createShellEgress({ connector, dnsFetch: vi.fn() as unknown as typeof fetch, policy: { allowedHosts: ["api.example.net"] } });
    await expect(egress(new Request("https://api.example.net/", { method: "POST", body: `key=${KEY}` }))).rejects.toBeInstanceOf(EgressDlpBlockError);
    expect(connector).not.toHaveBeenCalled();
  });
});
