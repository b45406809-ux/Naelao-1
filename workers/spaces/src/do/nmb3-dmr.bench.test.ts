/** NMB-3 DMR (master spec D05): questions about earlier chats, from the MemGPT paper's set (MemGPT/MSC-Self-Instruct,
 *  Apache 2.0, not in the repo). Writes what chat search found, for scripts/memory-qa-bench.mjs. Set DMR_PATH and
 *  NMB_QA_OUT; with NMB_BUILT_KEY the product's meaning search (paid) is written beside the word search as `other`. */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";
import { searchByMeaning } from "./message-meaning.js";
import { searchMessages } from "./message-search.js";

type Row = { dialog: Array<{ text: string }>; previous_dialogs: Array<{ dialog: Array<{ text: string }> }>; self_instruct: { B: string; A: string } };
const path = process.env["DMR_PATH"], out = process.env["NMB_QA_OUT"], key = process.env["NMB_BUILT_KEY"];

it.skipIf(!path || !out)("NMB-3 DMR search", async () => {
  // Every fifth of the 500, so the 100 are always the same.
  const rows = readFileSync(path!, "utf8").trim().split("\n").filter((_, i) => i % 5 === 0).map((line) => JSON.parse(line) as Row);
  const questions: unknown[] = [];
  for (const row of rows) {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "nmb3" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('p','space','P','public','active','a','2026-01-01T00:00:00Z')");
    const post = (to: string, body: unknown) => space.fetch(new Request(`http://space${to}`, { method: "POST", body: JSON.stringify(body) }));
    for (const [s, chat] of [...row.previous_dialogs, { dialog: row.dialog }].entries()) {
      await post("/threads", { id: `t${s}`, space_id: "space", project_id: "p", created_by: "u", thread_tier: "tier_4_scratchpad" });
      await post("/sessions", { id: `s${s}`, space_id: "space", tenant_id: "t", thread_id: `t${s}`, end_user_id: "u" });
      storage.sql.exec("UPDATE threads SET chat_kind='owner', created_by='u', session_id=? WHERE id=?", `s${s}`, `t${s}`);
      for (const [n, turn] of chat.dialog.entries()) {
        storage.sql.exec("INSERT INTO messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)", `${s}:${n}`, `s${s}`,
          n % 2 ? "assistant" : "user", `Speaker ${(n % 2) + 1}: ${turn.text}`, s * 1000 + n);
      }
    }
    const format = (found: Record<string, unknown>[]) => found.map((m) => `[chat ${Number(String(m["session_id"]).slice(1)) + 1}] ${m["content"]}`);
    const asked = row.self_instruct.B;
    questions.push({ type: "dmr", question: asked, answer: row.self_instruct.A, found: format(searchMessages(storage.sql as never, "s0", "u", asked, 10)),
      ...(key ? { other: format(await searchByMeaning(storage.sql as never, key, "s0", "u", asked, 10) as Record<string, unknown>[]) } : {}) });
  }
  writeFileSync(out!, JSON.stringify(questions));
  expect(questions).toHaveLength(100);
}, 1_200_000);
