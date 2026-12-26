import { describe, expect, it } from "vitest";
import { MicroAppDO } from "./MicroAppDO.js";

// D15-03 (master spec D15.8 item 3 and Ruling R-D15-2): public page action submissions are
// append-only. Each accepted submission is one new row; no statement may update or delete a row.

const cursor = <T>(rows: T[] = []) => ({
  toArray: () => rows,
  one: () => rows[0],
  raw: function* () { for (const row of rows) yield row; },
  [Symbol.iterator]: function* () { for (const row of rows) yield row; },
});

interface SubmissionRow { submission_id: string; slug: string; action: string; action_key: string; payload_json: string; created_at: string }

function createSqlDouble() {
  const metadata = new Map<string, string>();
  const pages = new Map<string, { html: string; actions_json: string }>();
  const reviews = new Map<string, { actor_id: string; slug: string; artifact_sha256: string; expires_at: number }>();
  const publications = new Map<string, { actor_id: string; slug: string; artifact_sha256: string; published_at: string }>();
  const consumed = new Set<string>();
  const submissions: SubmissionRow[] = [];
  const statements: string[] = [];
  const sql = {
    databaseSize: 0,
    exec(query: string, ...args: unknown[]) {
      statements.push(query);
      if (/^\s*(UPDATE|DELETE)\b[\s\S]*public_page_action_submissions/i.test(query)) throw new Error(`append-only table mutated: ${query.slice(0, 60)}`);
      if (query.includes("SELECT value FROM gadget_metadata WHERE key = 'app_id'")) {
        const value = metadata.get("app_id"); return cursor(value ? [{ value }] : []);
      }
      if (query.includes("SELECT value FROM gadget_metadata WHERE key = ?")) {
        const value = metadata.get(String(args[0])); return cursor(value ? [{ value }] : []);
      }
      if (query.startsWith("INSERT OR REPLACE INTO gadget_metadata") && args.length === 5) {
        metadata.set("app_id", String(args[0])); metadata.set("scope", String(args[1])); metadata.set("gadget_tier", String(args[2])); metadata.set("html", String(args[3])); metadata.set("html_sha256", String(args[4]));
      }
      if (query.startsWith("INSERT INTO gadget_public_pages")) pages.set(String(args[0]), { html: String(args[1]), actions_json: String(args[2]) });
      if (query.startsWith("INSERT INTO public_page_publications")) publications.set(String(args[0]), { actor_id: String(args[1]), slug: String(args[2]), artifact_sha256: String(args[3]), published_at: String(args[4]) });
      if (query.startsWith("SELECT artifact_sha256 FROM public_page_publications")) {
        const publication = [...publications.values()].reverse().find(item => item.slug === String(args[0])); return cursor(publication ? [{ artifact_sha256: publication.artifact_sha256 }] : []);
      }
      if (query.startsWith("INSERT INTO public_page_review_receipts")) reviews.set(String(args[0]), { actor_id: String(args[1]), slug: String(args[2]), artifact_sha256: String(args[3]), expires_at: Number(args[4]) });
      if (query.startsWith("SELECT actor_id,slug,artifact_sha256,expires_at FROM public_page_review_receipts")) {
        const receipt = reviews.get(String(args[0])); return cursor(receipt ? [receipt] : []);
      }
      if (query.startsWith("DELETE FROM public_page_review_receipts WHERE review_id=")) reviews.delete(String(args[0]));
      if (query.includes("SELECT html,actions_json FROM gadget_public_pages")) {
        const page = pages.get(String(args[0])); return cursor(page ? [page] : []);
      }
      if (query.includes("SELECT actions_json FROM gadget_public_pages")) {
        const page = pages.get(String(args[0])); return cursor(page ? [{ actions_json: page.actions_json }] : []);
      }
      if (query.startsWith("INSERT INTO consumed_public_action_nonces")) {
        const nonce = String(args[0]); if (consumed.has(nonce)) throw new Error("unique constraint"); consumed.add(nonce);
      }
      if (query.startsWith("INSERT INTO public_page_action_submissions")) {
        const [submission_id, slug, action, action_key, payload_json, created_at] = args.map(String);
        if (submissions.some(row => row.submission_id === submission_id)) throw new Error("unique constraint on submission_id");
        submissions.push({ submission_id: submission_id!, slug: slug!, action: action!, action_key: action_key!, payload_json: payload_json!, created_at: created_at! });
      }
      if (query.startsWith("SELECT submission_id,action,payload_json,created_at FROM public_page_action_submissions")) {
        return cursor(submissions.filter(row => row.slug === String(args[0])).map(({ submission_id, action, payload_json, created_at }) => ({ submission_id, action, payload_json, created_at })));
      }
      return cursor();
    },
  };
  return { sql, submissions, statements };
}

async function publishPage(instance: MicroAppDO, slug: string) {
  const draft = {
    slug, html: `<form><input name='email'><input name='note'><input type='hidden' value='{{NAELAO_ACTION_TOKEN:submit}}'></form>`,
    actions: { submit: { key: "lead-capture", fields: ["email", "note"] } },
  };
  const reviewed = await instance.fetch(new Request("https://do/page/review", { method: "POST", body: JSON.stringify({ actor_id: "owner", draft }) }));
  expect(reviewed.status).toBe(200);
  const receipt = await reviewed.json() as { review_id: string };
  const published = await instance.fetch(new Request("https://do/page/publish-reviewed", { method: "POST", body: JSON.stringify({ actor_id: "owner", review_id: receipt.review_id, draft }) }));
  expect(published.status).toBe(201);
}

async function renderToken(instance: MicroAppDO, slug: string): Promise<string> {
  const page = await instance.fetch(new Request(`https://do/page/render?spaceId=s&slug=${slug}`));
  const token = (await page.text()).match(/value='([^']+)'/)?.[1];
  expect(token).toBeTruthy();
  return token!;
}

describe("public page action submissions are append-only (D15-03)", () => {
  it("two accepted submissions produce two rows that are never overwritten", async () => {
    const { sql, submissions, statements } = createSqlDouble();
    const instance = new MicroAppDO({ storage: { sql, deleteAlarm: async () => undefined, setAlarm: async () => undefined } } as never, { PLATFORM_SECRET: "test-secret" });
    expect((await instance.fetch(new Request("https://do/initialize", { method: "POST", body: JSON.stringify({ appId: "leads", scope: "SPACE_SHARED", gadgetTier: 3 }) }))).status).toBe(201);
    await publishPage(instance, "signup");

    const first = await renderToken(instance, "signup");
    const second = await renderToken(instance, "signup");
    const post = (token: string, payload: Record<string, unknown>, client: string) => instance.fetch(new Request("https://do/page/action?spaceId=s&slug=signup&action=submit", {
      method: "POST", headers: { "x-naelao-page-client": client }, body: JSON.stringify({ token, payload }),
    }));
    expect((await post(first, { email: "ada@example.test", note: "first" }, "a".repeat(64))).status).toBe(202);
    expect((await post(second, { email: "grace@example.test", note: "second" }, "b".repeat(64))).status).toBe(202);

    expect(submissions).toHaveLength(2);
    expect(submissions.map(row => JSON.parse(row.payload_json))).toEqual([
      { email: "ada@example.test", note: "first" },
      { email: "grace@example.test", note: "second" },
    ]);
    expect(new Set(submissions.map(row => row.submission_id)).size).toBe(2);
    expect(statements.filter(query => /public_page_action_submissions/.test(query) && /^\s*(UPDATE|DELETE)\b/i.test(query))).toEqual([]);
  });

  it("lists submissions for a page in insertion order through the submissions route", async () => {
    const { sql } = createSqlDouble();
    const instance = new MicroAppDO({ storage: { sql, deleteAlarm: async () => undefined, setAlarm: async () => undefined } } as never, { PLATFORM_SECRET: "test-secret" });
    await instance.fetch(new Request("https://do/initialize", { method: "POST", body: JSON.stringify({ appId: "leads", scope: "SPACE_SHARED", gadgetTier: 3 }) }));
    await publishPage(instance, "contact");
    const token = await renderToken(instance, "contact");
    const accepted = await instance.fetch(new Request("https://do/page/action?spaceId=s&slug=contact&action=submit", {
      method: "POST", headers: { "x-naelao-page-client": "c".repeat(64) }, body: JSON.stringify({ token, payload: { email: "list@example.test" } }),
    }));
    expect(accepted.status).toBe(202);
    const listed = await instance.fetch(new Request("https://do/page/submissions?slug=contact"));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ submissions: [expect.objectContaining({ action: "submit", payload: { email: "list@example.test" } })] });
  });
});
