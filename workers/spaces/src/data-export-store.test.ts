import { describe, expect, it } from "vitest";
import { callStore, seededStorage } from "./data-export-test-helpers.js";

async function everything(storage: ReturnType<typeof seededStorage>, user_id: string, scope: "user" | "space") {
  const who = { tenant_id: "t1", space_id: "s1", user_id, scope };
  const out: unknown[] = [];
  const index = (await callStore(storage, "index", who)).json;
  out.push(index);
  for (const session of index.sessions) out.push((await callStore(storage, "messages", { ...who, session_id: session.id })).json);
  for (const section of ["facts", "notes", "files", "tasks", "suggestions", "imports"]) out.push((await callStore(storage, "rows", { ...who, section })).json);
  return { index, text: JSON.stringify(out) };
}

describe("data export store", () => {
  it("gives a person their own chats, memory and files, and nobody else's", async () => {
    const { text } = await everything(seededStorage(), "alex", "user");
    for (const own of ["ALEX-SECRET-CHAT", "alex in shared", "ALEX-PRIVATE-FACT", "ALEX-NOTE", "ALEX-FILE"]) expect(text).toContain(own);
    for (const other of ["SAM-SECRET-CHAT", "sam in shared", "SAM-PRIVATE-FACT", "SAM-NOTE", "SAM-FILE", "SAM-BOT-FACT", "sam-bot", "TEAM-FACT"]) expect(text).not.toContain(other);
  });

  it("gives a Space admin the shared data, never another member's private facts or chats", async () => {
    const { text, index } = await everything(seededStorage(), "alex", "space");
    for (const mine of ["ALEX-SECRET-CHAT", "alex in shared", "sam in shared", "TEAM-FACT", "ALEX-FILE"]) expect(text).toContain(mine);
    for (const other of ["SAM-SECRET-CHAT", "SAM-PRIVATE-FACT", "SAM-NOTE", "SAM-FILE", "SAM-BOT-FACT"]) expect(text).not.toContain(other);
    expect(index.projects.map((p: { id: string }) => p.id).sort()).toEqual(["alex-bot", "team"]);
  });

  it("refuses a chat outside the caller's set, a wrong signature and a wrong tenant", async () => {
    const storage = seededStorage();
    const who = { tenant_id: "t1", space_id: "s1", user_id: "alex", scope: "space" };
    expect((await callStore(storage, "messages", { ...who, session_id: "sam-private" })).status).toBe(404);
    expect((await callStore(storage, "index", who, "other-secret")).status).toBe(403);
    expect((await callStore(storage, "index", { ...who, tenant_id: "t2" })).status).toBe(403);
  });

  it("names only solely owned bots and private chats for runtime erasure, and removes those files", async () => {
    const storage = seededStorage();
    const res = await callStore(storage, "erase-runtime", { tenant_id: "t1", space_id: "s1", user_id: "alex", scope: "user" });
    expect(res.json).toEqual({ project_ids: ["alex-bot"], session_ids: ["alex-private"] });
    expect(storage.sql.exec("SELECT path FROM workspace_files").toArray()).toEqual([{ path: "s.txt" }]);
  });
});

describe("chats the person deleted or can no longer read", () => {
  it("are still listed, so what agent sessions remember about them is found", async () => {
    const storage = seededStorage();
    const who = { tenant_id: "t1", space_id: "s1", user_id: "alex", scope: "user" };
    storage.sql.exec("UPDATE threads SET status = 'archived' WHERE session_id = 'alex-private'");
    storage.sql.exec("DELETE FROM messages WHERE session_id = 'shared'");
    storage.sql.exec("UPDATE shared_project_memberships SET status = 'revoked' WHERE principal_id = 'alex'");
    const { json } = await callStore(storage, "index", who);
    expect(json.sessions.map((s: { id: string; whole: boolean }) => [s.id, s.whole])).toEqual([["alex-private", true], ["shared", false]]);
  });
});
