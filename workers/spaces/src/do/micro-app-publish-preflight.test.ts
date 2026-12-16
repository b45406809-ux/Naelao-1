import { describe, expect, it } from "vitest";
import { MicroAppDO } from "./MicroAppDO.js";

// D15-09 wiring: the owner review (POST /page/review) and the final publish (POST
// /page/publish-reviewed) both run the publish preflight scan. Secrets block before any review
// receipt or publication row is written; PII and external-resource findings are returned as
// warnings on the review card.

const cursor = <T>(rows: T[] = []) => ({
  toArray: () => rows,
  one: () => rows[0],
  raw: function* () { for (const row of rows) yield row; },
  [Symbol.iterator]: function* () { for (const row of rows) yield row; },
});

function makeInstance() {
  const writes: string[] = [];
  const sql = { exec(query: string) {
    if (/^\s*(INSERT|DELETE|UPDATE)/i.test(query)) writes.push(query.trim().split(/\s+/).slice(0, 3).join(" "));
    return cursor();
  } };
  const instance = new MicroAppDO({ storage: { sql, deleteAlarm: async () => undefined, setAlarm: async () => undefined } } as never, { PLATFORM_SECRET: "test-secret" });
  return { instance, writes };
}

const actions = { submit: { key: "signup", fields: ["email"] } };

describe("MicroAppDO publish preflight wiring (D15-09)", () => {
  it("blocks the owner review of a page that carries a secret, with no receipt written", async () => {
    const { instance, writes } = makeInstance();
    const response = await instance.fetch(new Request("https://do/page/review", {
      method: "POST",
      body: JSON.stringify({ actor_id: "owner", draft: { slug: "leaky", html: "<p>ghp_abcdefghijklmnopqrstuvwxyz0123456789</p>{{NAELAO_ACTION_TOKEN:submit}}", actions } }),
    }));
    expect(response.status).toBe(422);
    const body = await response.json() as { error: string; findings: Array<{ rule: string }>; preflight?: unknown };
    expect(body.error).toBe("public_page_preflight_blocked");
    expect(body.findings.map(finding => finding.rule)).toContain("github-token");
    expect(JSON.stringify(body)).not.toContain("ghp_abcdef");
    expect(writes.filter(query => /public_page_review_receipts/.test(query))).toEqual([]);
  });

  it("returns PII and off-site form findings as warnings on the review card", async () => {
    const { instance } = makeInstance();
    const response = await instance.fetch(new Request("https://do/page/review", {
      method: "POST",
      body: JSON.stringify({ actor_id: "owner", draft: { slug: "contact", html: "<p>Write jane.doe@gmail.com</p><form action=\"https://collect.example.net/post\">{{NAELAO_ACTION_TOKEN:submit}}</form>", actions } }),
    }));
    expect(response.status).toBe(200);
    const body = await response.json() as { review_id: string; preflight: { status: string; findings: Array<{ rule: string; severity: string }> } };
    expect(body.preflight.status).toBe("warn");
    expect(body.preflight.findings.map(finding => finding.rule).sort()).toEqual(["off-site-form", "pii-email"]);
    expect(body.preflight.findings.every(finding => finding.severity === "warn")).toBe(true);
  });

  it("refuses the final publish of a page that carries a secret before checking the review receipt", async () => {
    const { instance, writes } = makeInstance();
    const response = await instance.fetch(new Request("https://do/page/publish-reviewed", {
      method: "POST",
      body: JSON.stringify({ actor_id: "owner", review_id: "00000000-0000-4000-8000-000000000000", draft: { slug: "leaky", html: "<p>AKIAIOSFODNN7EXAMPLE</p>{{NAELAO_ACTION_TOKEN:submit}}", actions } }),
    }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "public_page_preflight_blocked" });
    expect(writes.filter(query => /public_page_publications/.test(query))).toEqual([]);
  });
});
