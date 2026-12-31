// Test-only: a real SpaceDO schema with two members, their private chats, bots, facts and files.
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS } from "./do/SpaceDO.js";
import { handleDataExport } from "./data-export-store.js";

const SECRET = "export-test-secret";

export function seededStorage() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const run = (sql: string, ...params: unknown[]) => storage.sql.exec(sql, ...params);
  const project = (id: string, owner: string | null, entity = "bot") => run(
    "INSERT INTO projects (id, space_id, name, owner_user_id, entity_type) VALUES (?, 's1', ?, ?, ?)", id, id, owner, entity);
  project("alex-bot", "alex");
  project("sam-bot", "sam");
  project("team", null, "shared_project");
  const chat = (id: string, user: string, bot: string, text: string) => {
    run("INSERT INTO sessions (id, space_id, tenant_id, end_user_id) VALUES (?, 's1', 't1', ?)", id, user);
    run("INSERT INTO threads (id, space_id, user_id, project_id, title, session_id, chat_kind) VALUES (?, 's1', ?, ?, ?, ?, 'owner')", `th-${id}`, user, bot, id, id);
    run("INSERT INTO messages (id, session_id, role, content, author_type, author_id) VALUES (?, ?, 'user', ?, 'user', ?)", `m-${id}`, id, text, user);
  };
  chat("alex-private", "alex", "alex-bot", "ALEX-SECRET-CHAT");
  chat("sam-private", "sam", "sam-bot", "SAM-SECRET-CHAT");
  chat("shared", "sam", "team", "sam in shared");
  run("INSERT INTO messages (id, session_id, role, content, author_type, author_id) VALUES ('m-shared-alex', 'shared', 'user', 'alex in shared', 'user', 'alex')");
  for (const [user, role] of [["alex", "owner"], ["sam", "member"]]) run(
    `INSERT INTO shared_project_memberships (id, space_id, project_id, principal_type, principal_id, role, status, inviter_id, revision, created_at, updated_at)
     VALUES (?, 's1', 'team', 'human', ?, ?, 'active', 'alex', 1, datetime('now'), datetime('now'))`, `sp-${user}`, user, role);
  const fact = (id: string, project_id: string, attribute: string, owner: string | null, visibility = owner ? "owner_only" : "bot") => run(
    "INSERT INTO project_facts (id, project_id, entity, relation, attribute, owner_user_id, visibility) VALUES (?, ?, ?, 'is', ?, ?, ?)", id, project_id, id, attribute, owner, visibility);
  fact("f1", "team", "TEAM-FACT", null);
  fact("f2", "team", "SAM-PRIVATE-FACT", "sam");
  fact("f3", "sam-bot", "SAM-BOT-FACT", null);
  fact("f4", "alex-bot", "ALEX-PRIVATE-FACT", "alex");
  run("INSERT INTO project_notes (id, project_id, audience, text, created_at) VALUES ('n1','team','user:sam','SAM-NOTE', datetime('now')), ('n2','team','user:alex','ALEX-NOTE', datetime('now'))");
  run("INSERT INTO workspace_files (project_id, path, content, content_hash, size_bytes, updated_at) VALUES ('alex-bot','a.txt','ALEX-FILE','h',9,'now'), ('sam-bot','s.txt','SAM-FILE','h',8,'now')");
  return storage;
}

export async function callStore(storage: ReturnType<typeof seededStorage>, path: string, body: Record<string, unknown>, secret = SECRET) {
  const res = await handleDataExport(storage.sql as never, await signInternalRequest(new Request(`http://space-do/data-export/${path}`, {
    method: "POST", headers: { "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken(secret, "t1") }, body: JSON.stringify(body),
  }), secret), SECRET);
  return { status: res.status, json: await res.json() as Record<string, any> };
}
