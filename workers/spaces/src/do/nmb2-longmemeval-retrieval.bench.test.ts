/** NMB-2 LongMemEval-S (master spec D05), retrieval only: does chat search reach the messages and chats that hold the
 *  answer? No model. The dataset (xiaowu0162/longmemeval-cleaned, MIT) is not in the repo: set LONGMEMEVAL_PATH. */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";
import { searchByMeaning } from "./message-meaning.js";
import { excerptFor, searchMessages } from "./message-search.js";

type Turn = { role: string; content: string; has_answer?: boolean };
type Item = { question_id: string; question_type: string; question: string; answer: unknown; question_date: string; haystack_dates: string[]; haystack_sessions: Turn[][]; haystack_session_ids: string[]; answer_session_ids: string[] };
const path = process.env["LONGMEMEVAL_PATH"];
// With NMB_BUILT_KEY, the questions named in NMB_IDS are searched by the product's own meaning search (paid).
const builtKey = process.env["NMB_BUILT_KEY"];
// A second ranking (message ids per question, for a fixed set of questions) to answer from, next to word search.
const other = process.env["NMB_IDS"] ? (JSON.parse(readFileSync(process.env["NMB_IDS"], "utf8")) as Record<string, Record<string, string[]>>)["lme"] : undefined;

it.skipIf(!path)("NMB-2 LongMemEval retrieval", async () => {
  const items = JSON.parse(readFileSync(path!, "utf8")) as Item[];
  const forQa: unknown[] = [];
  const ranks: Record<string, unknown> = {};
  let unembedded = 0;
  const totals = new Map<string, { n: number; chats5: number; chats10: number; turns10: number; turnsN: number }>();
  for (const item of items) {
    // "_abs" questions ask about things never said, so there is nothing to find.
    const neverSaid = item.question_id.endsWith("_abs");
    if (neverSaid && !process.env["NMB_QA_OUT"] && !process.env["NMB_RANK_OUT"]) continue;
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "nmb2" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p','space','P','public','active','a','2026-01-01T00:00:00Z')");
    const post = (to: string, body: unknown) => space.fetch(new Request(`http://space${to}`, { method: "POST", body: JSON.stringify(body) }));
    const wantedTurns = new Set<string>();
    for (const [s, turns] of item.haystack_sessions.entries()) {
      await post("/threads", { id: `t${s}`, space_id: "space", project_id: "p", created_by: "u", thread_tier: "tier_4_scratchpad" });
      await post("/sessions", { id: `s${s}`, space_id: "space", tenant_id: "t", thread_id: `t${s}`, end_user_id: "u" });
      storage.transactionSync(() => {
        for (const [n, turn] of turns.entries()) {
          storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)", `${s}:${n}`, `s${s}`, turn.role, turn.content, s * 1000 + n);
          if (turn.has_answer) wantedTurns.add(`${s}:${n}`);
        }
      });
    }
    const wantedChats = new Set(item.answer_session_ids.map((id) => `s${item.haystack_session_ids.indexOf(id)}`));
    const found = searchMessages(storage.sql as never, "s0", "u", item.question, 10);
    const format = (rows: Record<string, unknown>[]) => rows.map((row) => `[${item.haystack_dates[Number(String(row["session_id"]).slice(1))]}] ${row["role"]}: ${row["content"]}`);
    const asked = item.question.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3);
    let built: Record<string, unknown>[] | undefined;
    if (builtKey && other?.[item.question_id]) {
      const left = () => Number((storage.sql.exec("SELECT COUNT(*) AS n FROM messages WHERE trim(content) != '' AND rowid NOT IN (SELECT message_rowid FROM message_vectors)").toArray()[0] as { n: number }).n);
      // The product embeds at most 512 messages in one search, so a long history takes a few.
      for (let pass = 0; pass < 4; pass++) {
        built = await searchByMeaning(storage.sql as never, builtKey, "s0", "u", item.question, 10) as Record<string, unknown>[];
        if (!left()) break;
      }
      unembedded += left();
    }
    const otherFound = built ?? other?.[item.question_id]?.map((id) => {
      const [row] = storage.sql.exec("SELECT session_id, role, content FROM messages WHERE id = ?", id).toArray() as Record<string, unknown>[];
      return { ...row!, content: excerptFor(String(row!["content"]), asked) };
    });
    if (!other || otherFound) forQa.push({ ...(otherFound ? { other: format(otherFound) } : {}), type: neverSaid ? "never said" : item.question_type, question: `(Asked on ${item.question_date}) ${item.question}`, answer: neverSaid ? null : String(item.answer),
      found: format(found) });
    if (process.env["NMB_RANK_OUT"]) ranks[item.question_id] = { type: neverSaid ? "never said" : item.question_type, wanted: [...wantedTurns], chats: [...wantedChats],
      words: searchMessages(storage.sql as never, "s0", "u", item.question, 100).map((row) => row["message_id"]) };
    if (neverSaid) continue;
    const chats = (k: number) => { const got = new Set(found.slice(0, k).map((row) => row["session_id"])); return [...wantedChats].filter((id) => got.has(id)).length / wantedChats.size; };
    const ids = new Set(found.map((row) => row["message_id"]));
    for (const key of ["all", item.question_type]) {
      const row = totals.get(key) ?? { n: 0, chats5: 0, chats10: 0, turns10: 0, turnsN: 0 };
      row.n++; row.chats5 += chats(5); row.chats10 += chats(10);
      if (wantedTurns.size) { row.turnsN++; row.turns10 += [...wantedTurns].filter((id) => ids.has(id)).length / wantedTurns.size; }
      totals.set(key, row);
    }
  }
  if (builtKey) process.stdout.write(`NMB2 built: messages left without an embedding ${unembedded}\n`);
  for (const [key, r] of totals) process.stdout.write(`NMB2 ${key}: n=${r.n} chats@5=${(r.chats5 / r.n).toFixed(3)} chats@10=${(r.chats10 / r.n).toFixed(3)} messages@10=${(r.turns10 / r.turnsN).toFixed(3)}\n`);
  if (process.env["NMB_RANK_OUT"]) writeFileSync(process.env["NMB_RANK_OUT"], JSON.stringify(ranks));
  if (process.env["NMB_QA_OUT"]) writeFileSync(process.env["NMB_QA_OUT"], JSON.stringify(forQa));
  expect(totals.get("all")!.n).toBeGreaterThan(400);
}, 5_400_000);
