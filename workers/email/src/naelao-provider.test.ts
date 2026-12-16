// D12b.8.5: the Naelao Email adapter passes the shared EmailProvider contract against the real worker app
// (in-memory SQLite with the real migrations, fake transports). No network, no live provider.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import app from "./index.js";
import { generateApiKey, keyPrefix, sha256Hex } from "./keys.js";
import { createNaelaoEmailProvider } from "./naelao-provider.js";
import { runEmailProviderContract, type EmailProviderHarness } from "./provider-contract.js";
import { EmailProviderError } from "./provider.js";
import { fixture, type Fixture } from "./test-helpers.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
void DatabaseSync;
const SUPPRESSED = "contract-suppressed@example.invalid";
const ALL = ["inboxes:read", "inboxes:write", "messages:read", "messages:send", "usage:read"];

async function harnessFor(): Promise<EmailProviderHarness> {
  const f: Fixture = fixture();
  const tenant = "tc1";
  const key = generateApiKey();
  f.db.prepare("INSERT INTO nemail_tenants(id,created_at) VALUES(?, datetime('now', '-20 days'))").run(tenant);
  f.db.prepare("INSERT INTO nemail_api_keys(id,nemail_tenant_id,key_hash,key_prefix,scopes_json) VALUES(?,?,?,?,?)")
    .run(`k_${tenant}`, tenant, await sha256Hex(key), keyPrefix(key), JSON.stringify(ALL));
  const inboxId = `inb_${tenant}`;
  f.db.prepare("INSERT INTO nemail_inboxes(id,nemail_tenant_id,domain,local_part,address,display_name) VALUES(?,?,?,?,?,?)")
    .run(inboxId, tenant, "mail.naelao.test", "bot", `bot-${tenant}@mail.naelao.test`, "Bot");
  f.db.prepare("INSERT INTO nemail_suppressions(id,nemail_tenant_id,address,reason) VALUES('s-contract',?,?,'manual')").run(tenant, SUPPRESSED);
  const provider = createNaelaoEmailProvider({
    apiKey: key,
    transport: (request) => app.fetch(request, f.env as never),
  });
  return {
    provider,
    inboxId,
    suppressedAddress: SUPPRESSED,
    unknownInboxId: "inb_does_not_exist",
    transmittedTo: () => f.sent.map(s => s.to),
  };
}

runEmailProviderContract("naelao_email", harnessFor);

describe("Naelao Email adapter transport", () => {
  it("maps an unexpected backend failure to a typed error without leaking the body", async () => {
    const provider = createNaelaoEmailProvider({
      apiKey: "nem_" + "x".repeat(43),
      transport: async () => new Response(JSON.stringify({ error_code: "send_failed", message: "upstream" }), { status: 502 }),
    });
    const error = await provider.sendMessage("inb_x", { to: ["a@example.invalid"], subject: "s" }, "k").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailProviderError);
    expect(error).toMatchObject({ code: "send_failed", status: 502 });
  });

  it("sends the bearer key and the idempotency key on every write", async () => {
    const seen: Request[] = [];
    const provider = createNaelaoEmailProvider({
      apiKey: "nem_" + "y".repeat(43),
      transport: async (request) => {
        seen.push(request);
        return new Response(JSON.stringify({ data: { message_id: "m1", thread_id: null, status: "sent" } }), { status: 201 });
      },
    });
    await provider.sendMessage("inb_x", { to: ["a@example.invalid"], subject: "s" }, "idem-1");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer nem_" + "y".repeat(43));
    expect(seen[0]?.headers.get("idempotency-key")).toBe("idem-1");
    expect(seen[0]?.url).toContain("/v1/inboxes/inb_x/messages/send");
  });
});
