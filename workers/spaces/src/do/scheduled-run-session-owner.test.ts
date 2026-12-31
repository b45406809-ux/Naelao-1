import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { SpaceDO } from "./SpaceDO.js";

/** A scheduled run's chat saved with no owner: the schedule's creator, and nobody else, may take it. */
function fixture(metadata: Record<string, unknown>) {
  const session = { id: "s1", space_id: "space-a", tenant_id: "tenant-a", end_user_id: null as string | null, metadata: JSON.stringify(metadata) };
  const db = createFakeD1([
    "CREATE TABLE scheduled_jobs (id TEXT, space_id TEXT, tenant_id TEXT, created_by_user_id TEXT)",
    "INSERT INTO scheduled_jobs VALUES ('job-1', 'space-a', 'tenant-a', 'creator')",
  ]);
  const sql = {
    exec(query: string, ...args: unknown[]) {
      if (query.includes("AS job_id FROM sessions")) {
        const job = String(metadata.service_identity_id ?? "");
        const unowned = session.end_user_id === null && metadata.session_kind === "heartbeat" && job.startsWith("scheduled_job:");
        return { toArray: () => (unowned ? [{ ...session, job_id: job.slice(14) }] : []) };
      }
      if (query.startsWith("UPDATE sessions SET end_user_id")) session.end_user_id = String(args[0]);
      if (query.includes("FROM sessions WHERE id = ?")) return { toArray: () => [session] };
      return { toArray: () => [], rowsWritten: 0 };
    },
  };
  const object = new SpaceDO(
    { storage: { sql, transactionSync: (fn: () => unknown) => fn(), setAlarm: async () => undefined } } as never,
    { PLATFORM_DB: db } as never,
  );
  const open = async (userId: string) => (await object.fetch(new Request(`https://space/sessions/s1?end_user_id=${userId}`))).status;
  return { session, open };
}

const scheduled = { session_kind: "heartbeat", service_identity_id: "scheduled_job:job-1" };

describe("unowned scheduled run chats", () => {
  it("refuses anyone else and opens for the schedule's creator", async () => {
    const h = fixture(scheduled);
    expect(await h.open("someone-else")).toBe(404);
    expect(h.session.end_user_id).toBeNull();
    expect(await h.open("creator")).toBe(200);
    expect(h.session.end_user_id).toBe("creator");
  });

  it("leaves other unowned chats closed", async () => {
    const h = fixture({ session_kind: "heartbeat" });
    expect(await h.open("creator")).toBe(404);
  });
});
