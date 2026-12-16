// D18.M1.1 (T0-1, T0-2) and D18.M1.2 (T0-3): every emitter uses a catalogue kind, unknown kinds are refused
// at /internal/notify, and owner-private kinds never resolve to a Space admin.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { isNotificationKind, NOTIFICATION_CATALOGUE, resolveRecipients } from "../../workers/notifications/src/catalogue";
import worker from "../../workers/notifications/src/index";

describe("D18.M1.1 notification catalogue", () => {
  it("T0-1: every createSpaceNotification call in the agent DO uses a literal catalogue kind", () => {
    const source = readFileSync(new URL("../../workers/agents/src/do/NaelaoAgentDO.ts", import.meta.url), "utf8");
    const calls = source.split("this.createSpaceNotification(").slice(1);
    expect(calls.length).toBeGreaterThanOrEqual(8);
    for (const call of calls) {
      const window = call.slice(0, 400);
      const match = /kind:\s*("([a-z_]+)"|[^,\n}]+)/.exec(window);
      expect(match, `non-literal or missing kind near: ${window.slice(0, 80)}`).not.toBeNull();
      expect(match?.[2], `kind ${match?.[1]} is not in the catalogue`).toBeDefined();
      expect(isNotificationKind(match?.[2])).toBe(true);
    }
  });

  it("T0-2: /internal/notify refuses an unknown kind before claiming or sending", async () => {
    const fetch = vi.fn(async () => Response.json({ id: "should-not-send" }));
    vi.stubGlobal("fetch", fetch);
    const db = { prepare: vi.fn(() => ({ bind: () => ({ first: async () => ({ status: "active" }), run: async () => ({ meta: { changes: 1 } }) }) })) };
    const env = { ENVIRONMENT: "test", RESEND_API_KEY: "k", RESEND_API_URL: "https://resend.test", WEBHOOK_SIGNING_SECRET: "s", PLATFORM_DB: db as never };
    const response = await worker.fetch!(new Request("https://notifications/internal/notify", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
      body: JSON.stringify({ channel: "email", notification_id: "op-x", kind: "made_up_kind", to: "a@example.test", subject: "s", body: "b" }),
    }), env as never, {} as ExecutionContext);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error_code: "unknown_notification_kind" });
    expect(fetch).not.toHaveBeenCalled();
    expect(db.prepare.mock.calls.some(([sql]) => String(sql).includes("notification_delivery_attempts"))).toBe(false);
    vi.unstubAllGlobals();
  });

  it("every catalogue entry has a severity, privacy class and at least one default channel", () => {
    for (const descriptor of Object.values(NOTIFICATION_CATALOGUE)) {
      expect(["info", "warning", "critical"]).toContain(descriptor.severity);
      expect(["owner_only", "space_admins", "members"]).toContain(descriptor.privacyClass);
      expect(descriptor.defaultChannels.length).toBeGreaterThan(0);
    }
  });
});

describe("D18.M1.2 recipient resolution", () => {
  const audience = { ownerUserId: "owner-1", adminUserIds: ["admin-1"], memberUserIds: ["member-1"] };

  it("T0-3: an owner-private run failure never resolves to a Space admin", () => {
    expect(resolveRecipients("run_failed", audience)).toEqual(["owner-1"]);
  });

  it("space_admins kinds reach owner and admins but not members", () => {
    expect(resolveRecipients("approval_requested", audience)).toEqual(["owner-1", "admin-1"]);
  });
});
