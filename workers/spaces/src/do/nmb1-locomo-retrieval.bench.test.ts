/** NMB-1 LoCoMo-R (master spec D05): does chat search bring back the message that holds the answer? No model.
 *  The dataset (snap-research/locomo, CC BY-NC 4.0) is not in the repo: set LOCOMO_PATH to locomo10.json to run it. */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { excerptFor, searchMessages } from "./message-search.js";

type Turn = { speaker: string; dia_id: string; text?: string; blip_caption?: string };
type Sample = { conversation: Record<string, unknown>; qa: Array<{ question: string; answer?: unknown; evidence?: string[]; category: number }> };
const path = process.env["LOCOMO_PATH"];
// Facts pulled from each message ("<conversation>/<dia_id>" to entities), indexed beside its text (NMB_FACTS).
const facts = process.env["NMB_FACTS"] ? (JSON.parse(readFileSync(process.env["NMB_FACTS"], "utf8")) as Record<string, Array<{ text?: string }>>) : undefined;
// A second ranking (message ids per question, for a fixed set of questions) to answer from, next to word search.
const other = process.env["NMB_IDS"] ? (JSON.parse(readFileSync(process.env["NMB_IDS"], "utf8")) as Record<string, Record<string, string[]>>)["locomo"] : undefined;
const KINDS: Record<number, string> = { 1: "several messages", 2: "time", 3: "open", 4: "single fact" };

it.skipIf(!path)("NMB-1 LoCoMo retrieval", async () => {
  const samples = JSON.parse(readFileSync(path!, "utf8")) as Sample[];
  const forQa: unknown[] = [];
  const ranks: Record<string, unknown> = {};
  const totals = new Map<string, { n: number; at5: number; at10: number }>();
  for (const [index, sample] of samples.entries()) {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "nmb1" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p','space','P','public','active','a','2026-01-01T00:00:00Z')");
    const post = (to: string, body: unknown) => space.fetch(new Request(`http://space${to}`, { method: "POST", body: JSON.stringify(body) }));
    for (let s = 1; Array.isArray(sample.conversation[`session_${s}`]); s++) {
      await post("/threads", { id: `t${s}`, space_id: "space", project_id: "p", created_by: "u", thread_tier: "tier_4_scratchpad" });
      await post("/sessions", { id: `s${s}`, space_id: "space", tenant_id: "t", thread_id: `t${s}`, end_user_id: "u" });
      for (const [n, turn] of (sample.conversation[`session_${s}`] as Turn[]).entries()) {
        storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,'user',?,?)", turn.dia_id, `s${s}`,
          `${turn.speaker}: ${turn.text ?? ""}${turn.blip_caption ? ` [photo: ${turn.blip_caption}]` : ""}${(facts?.[`${index}/${turn.dia_id}`] ?? []).map((f) => ` ${f.text ?? ""}`).join("")}`, s * 1000 + n);
      }
    }
    for (const [q, qa] of sample.qa.entries()) {
      if (process.env["NMB_RANK_OUT"]) ranks[`${index}:${q}`] = { type: qa.category === 5 ? "never said" : KINDS[qa.category], wanted: [...new Set((qa.evidence ?? []).flatMap((e) => e.match(/D\d+:\d+/g) ?? []))],
        words: searchMessages(storage.sql as never, "s1", "u", qa.question, 100).map((row) => row["message_id"]) };
      const format = (rows: Record<string, unknown>[]) => rows.map((row) => `[${sample.conversation[`${String(row["session_id"]).replace("s", "session_")}_date_time`]}] ${row["content"]}`);
      const asked = qa.question.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3);
      const otherFound = other?.[`${index}:${q}`]?.map((id) => {
        const [row] = storage.sql.exec("SELECT session_id, content FROM messages WHERE id = ?", id).toArray() as Record<string, unknown>[];
        return { ...row!, content: excerptFor(String(row!["content"]), asked) };
      });
      if (process.env["NMB_QA_OUT"] && (!other || otherFound)) forQa.push({ ...(otherFound ? { other: format(otherFound) } : {}), type: qa.category === 5 ? "never said" : KINDS[qa.category], question: qa.question, answer: qa.category === 5 ? null : String(qa.answer),
        found: format(searchMessages(storage.sql as never, "s1", "u", qa.question, 10)) });
      const wanted = [...new Set((qa.evidence ?? []).flatMap((e) => e.match(/D\d+:\d+/g) ?? []))];
      // Category 5 asks about things never said, so there is no message to find.
      if (qa.category === 5 || !wanted.length) continue;
      const ids = searchMessages(storage.sql as never, "s1", "u", qa.question, 10).map((row) => String(row["message_id"]));
      const share = (k: number) => wanted.filter((id) => ids.slice(0, k).includes(id)).length / wanted.length;
      for (const key of ["all", KINDS[qa.category]!, index < 5 ? "conversations 1-5" : "conversations 6-10"]) {
        const row = totals.get(key) ?? { n: 0, at5: 0, at10: 0 };
        row.n++; row.at5 += share(5); row.at10 += share(10); totals.set(key, row);
      }
    }
  }
  for (const [key, row] of totals) process.stdout.write(`NMB1 ${key}: n=${row.n} recall@5=${(row.at5 / row.n).toFixed(3)} recall@10=${(row.at10 / row.n).toFixed(3)}\n`);
  if (process.env["NMB_RANK_OUT"]) writeFileSync(process.env["NMB_RANK_OUT"], JSON.stringify(ranks));
  if (process.env["NMB_QA_OUT"]) writeFileSync(process.env["NMB_QA_OUT"], JSON.stringify(forQa));
  expect(totals.get("all")!.n).toBeGreaterThan(1000);
}, 300_000);
