import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

// D04.W4 / D04.M1.3 visibility probe for one message-bearing read: GET /threads/:id.
// Expectations follow the spec's visibility rule per chat kind (D04.M1.3). All cases are plain `it`:
// the former known mismatches were fixed by the chat-kind gate in SpaceDO.getThread.
// Personas: alice = creator / bot owner, bob = space member and project member, carol = space
// admin (not a creator). Outsiders with no Space membership are refused by the spaces router's
// requireSpaceMembership gate before the request reaches SpaceDO, so this DO-level probe covers
// members only.
type Persona = "alice" | "bob" | "carol";
type Kind = { id: string; threadTier: string; chatKind: string; threadKind: string; createdBy: string | null; groupProjectIds: string | null };

const kinds: Kind[] = [
  { id: "owner-scratchpad", threadTier: "tier_4_scratchpad", chatKind: "owner", threadKind: "primary", createdBy: "alice", groupProjectIds: null },
  { id: "owner-chat", threadTier: "tier_2_task", chatKind: "owner", threadKind: "primary", createdBy: "alice", groupProjectIds: null },
  { id: "group-chat", threadTier: "tier_1_team", chatKind: "group", threadKind: "primary", createdBy: "alice", groupProjectIds: null },
  { id: "customer-chat", threadTier: "tier_2_task", chatKind: "customer", threadKind: "channel", createdBy: null, groupProjectIds: null },
];

// Expected allow (true) / deny (false) per kind and persona, from D04.M1.3.
const expected: Record<string, Partial<Record<Persona, boolean>>> = {
  "owner-scratchpad": { alice: true, bob: false, carol: false },
  "owner-chat": { alice: true, bob: false, carol: false },
  "group-chat": { alice: true, bob: true },
  "customer-chat": { alice: true, bob: false },
};

async function harness() {
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "d04-visibility-probe" } as never);
  await space.fetch(new Request("http://space/"));
  storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('space','Test','business',0)");
  storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('space','alice','member'),('space','bob','member'),('space','carol','admin')");
  storage.sql.exec("INSERT INTO projects(id,space_id,name,created_by,visibility) VALUES('project','space','Test','alice','public')");
  storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('project','bob','viewer')");
  for (const kind of kinds) {
    storage.sql.exec(`INSERT INTO threads(id,space_id,project_id,thread_tier,chat_kind,thread_kind,created_by,group_project_ids,system_internal,session_id,created_at,updated_at)
      VALUES('${kind.id}','space','project','${kind.threadTier}','${kind.chatKind}','${kind.threadKind}',${kind.createdBy ? `'${kind.createdBy}'` : "NULL"},NULL,0,'${kind.id}-session',1,1)`);
  }
  const statusFor = async (threadId: string, viewer: Persona) => (await space.fetch(new Request(
    `http://space/threads/${threadId}?viewer_id=${viewer}`,
  ))).status;
  const get = (path: string, userId?: string) => space.fetch(new Request(`http://space${path}`, userId ? { headers: { "x-naelao-user-id": userId } } : undefined));
  const seedSession = (id: string, owner: string) => storage.sql.exec("INSERT INTO sessions(id,space_id,tenant_id,end_user_id,metadata,created_at,updated_at) VALUES(?,'space','t',?,'{}','2026-01-01','2026-01-01')", id, owner);
  return { statusFor, get, seedSession };
}

const personas: Persona[] = ["alice", "bob", "carol"];
describe("D04 visibility probe: GET /threads/:id per chat kind and persona (D04.W4)", () => {
  for (const kind of kinds) {
    for (const persona of personas) {
      const want = expected[kind.id]?.[persona];
      if (want === undefined) continue;
      const name = `${kind.id} as ${persona}: ${want ? "allowed" : "denied"}`;
      const run = async () => {
        const { statusFor } = await harness();
        const status = await statusFor(kind.id, persona);
        expect(status === 200).toBe(want);
      };
      it(name, run);
    }
  }
});

// The same rule on the thread list and on the transcript read behind each chat.
describe("D04 visibility probe: the thread list and session messages per chat kind and persona (D04.W4)", () => {
  for (const kind of kinds) {
    for (const persona of personas) {
      const want = expected[kind.id]?.[persona];
      if (want === undefined) continue;
      it(`${kind.id} as ${persona}: list ${want ? "shows" : "hides"} it, messages ${want ? "may" : "may not"} be read`, async () => {
        const { get, seedSession } = await harness();
        seedSession(`${kind.id}-session`, "alice");
        const listed = await get(`/threads?space_id=space&viewer_id=${persona}&project_id=project`);
        expect(listed.status).toBe(200);
        const ids = ((await listed.json()) as { data: Array<{ id: string }> }).data.map((thread) => thread.id);
        if (!want) expect(ids).not.toContain(kind.id);
        // The router sends the verified caller as end_user_id; the session belongs to alice.
        const messages = await get(`/sessions/${kind.id}-session/messages?end_user_id=${persona}`, persona);
        expect(messages.status === 200).toBe(persona === "alice");
      });
    }
  }
});
