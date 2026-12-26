import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { buildMemoryStore, initMemorySchema } from "./memory-os.js";

// D05.8.12 (episodic part): FTS5 with a porter stemmer replaces the OR-of-LIKEs scan, so
// "invoicing" finds "invoice" and recall stays bounded as the log grows.
describe("episodic FTS recall", () => {
  function store() {
    const storage = createDOStorage();
    initMemorySchema(storage.sql);
    return { sql: storage.sql, memory: buildMemoryStore({ sql: storage.sql, spaceId: "space", tenantId: "tenant" }) };
  }

  it("finds a stemmed match in the episodic log", async () => {
    const { memory } = store();
    await memory.remember({ userId: "alice", text: "We sent the invoice to the client on Monday", importance: 0.3 });
    const results = await memory.recall({ userId: "alice", text: "invoicing", limit: 5 });
    expect(results.some((row) => row.layer === "episodic" && row.text.includes("invoice"))).toBe(true);
  });

  it("does not return another user's stemmed match", async () => {
    const { memory } = store();
    await memory.remember({ userId: "bob", text: "Bob signed the invoice", importance: 0.3 });
    const results = await memory.recall({ userId: "alice", text: "invoicing", limit: 5 });
    expect(results.some((row) => row.text.includes("Bob signed"))).toBe(false);
  });

  it("does not let a removed episode keep matching", async () => {
    const { memory, sql } = store();
    const { id } = await memory.remember({ userId: "alice", text: "Quarterly invoice reminder", importance: 0.3 }) as { id: string };
    await memory.forget(id, "alice");
    const ftsRows = sql.exec(`SELECT id FROM episodic_fts WHERE id = ?`, id).toArray();
    expect(ftsRows).toEqual([]);
  });

  it("finds a run note that is older than the newest hundred", async () => {
    const { memory } = store();
    await memory.recordFabric({ userId: "alice", sessionId: "s0", summary: "Agreed the zebra contract renewal terms", keyInsights: [] });
    for (let i = 1; i <= 120; i++) await memory.recordFabric({ userId: "alice", sessionId: `s${i}`, summary: `routine note ${i}`, keyInsights: [] });
    const found = await memory.recallFabric({ userId: "alice", text: "zebra contract", limit: 3 });
    expect(found.map((row) => row.summary)).toContain("Agreed the zebra contract renewal terms");
  });
});
