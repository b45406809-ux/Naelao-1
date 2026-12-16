import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

// D04.W4 / D04.M1.3 visibility probe for one message-bearing read: GET /threads/:id.
// Expectations follow the spec's visibility rule per chat kind. Cases marked `it.fails` are known
// mismatches with the current implementation: they pass while the defect exists and must be
// flipped to `it` (and filed in docs/quality/defects.jsonl by the lead) when the defect is fixed.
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
  return { statusFor };
}

const personas: Persona[] = ["alice", "bob", "carol"];
// Known mismatches against D04.M1.3 with the current implementation (filed as defects by the lead).
const knownMismatch = new Set(["owner-chat:bob", "owner-chat:carol", "customer-chat:bob"]);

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
      if (knownMismatch.has(`${kind.id}:${persona}`)) it.fails(name, run);
      else it(name, run);
    }
  }
});
