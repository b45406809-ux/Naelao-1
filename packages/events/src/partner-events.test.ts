import { describe, expect, it } from "vitest";
import { buildFireParams, type EventEnvelope } from "./index.js";

const fire = (type: string, payload: Record<string, unknown>) => buildFireParams({ script_name: "notify.email", params: { subject: "Mine" } } as never,
  { type, space_id: "s", occurred_at: 1, payload } as EventEnvelope, { matched: true });

describe("partner events", () => {
  it("fill a trigger's script without overriding what the owner set", () => {
    expect(fire("partner.client_problem", { subject: "Bakery: a scheduled run failed", body: "10:00 UTC." }))
      .toMatchObject({ subject: "Mine", body: "10:00 UTC.", event_type: "partner.client_problem" });
  });
  it("leaves other events' payloads out, since a run can write them", () => {
    expect(fire("workspace.file_changed", { to: "someone@example.com" })).not.toHaveProperty("to");
  });
});
