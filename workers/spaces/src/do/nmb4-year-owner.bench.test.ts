/** NMB-4 (master spec D05): a year of one owner's facts through the Space memory store. No model, no spend. */
import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO } from "./SpaceDO.js";

const LIMIT = 8;
/** [subject, what about it, value, later value, question in ordinary words] */
const PLANTED: Array<[string, string, string, string, string]> = [
  ["dentist", "is", "Dr. Okafor", "Dr. Lindqvist", "who is my dentist?"],
  ["landlord", "is", "Sam Reyes", "Ana Petrov", "what's my landlord called"],
  ["accountant", "is", "Dana Levi", "Kofi Mensah", "can you remind me who the accountant is"],
  ["shop", "closes on", "Mondays", "Tuesdays", "which day does the shop close?"],
  ["invoices", "are sent in", "euros", "pounds", "what currency do we send invoices in"],
  ["delivery van", "registration is", "AB12 CDE", "XY34 ZKL", "what is the registration of the delivery van"],
  ["supplier for flour", "is", "Moinho Alto", "Farinha Sul", "who is our flour supplier"],
  ["card reader", "provider is", "SumUp", "Square", "which card reader provider do we use"],
  ["wifi network", "is named", "BakeryNet", "OvenNet", "what's the wifi network name"],
  ["insurance", "renews in", "March", "September", "when does the insurance renew"],
  ["oven", "service company is", "HeatFix", "Calor Lda", "who services the oven"],
  ["market stall", "is at", "Praça Nova", "Largo do Rio", "where is the market stall"],
];

/** Written before any tuning and never tuned on: the same facts asked another way. */
const HELD_OUT = ["tell me the dentist", "who's the landlord these days", "I need the accountant's name", "shop closing day?",
  "which currency are invoices in", "delivery van registration number please", "where do we buy flour from", "card reader company?",
  "what is our wifi called", "insurance renewal month", "oven service company", "market stall location"];

async function harness() {
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "nmb4" } as never);
  await space.fetch(new Request("http://space/"));
  storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('space','Bakery','business',0)");
  storage.sql.exec("INSERT INTO projects(id,space_id,name) VALUES('p','space','Bakery')");
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await space.fetch(new Request(`http://space/projects/p/memory/facts${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return { status: response.status, data: ((await response.json()) as { data?: Array<{ id?: string; entity: string; attribute: string }> }).data ?? [] };
  };
  const remember = (entity: string, relation: string, attribute: string) => call("POST", "?role_rank=0", { entity, relation, attribute });
  const recall = async (question: string) => (await call("GET", `?q=${encodeURIComponent(question)}&limit=${LIMIT}&role_rank=0`)).data;
  return { storage, call, remember, recall };
}

describe("NMB-4 year-owner", () => {
  it("finds planted facts, follows updates, leaves nothing after deletion and keeps each turn bounded", async () => {
    const { storage, call, remember, recall } = await harness();
    // Twelve months of unrelated notes around the planted ones.
    for (let month = 0; month < 12; month++) {
      for (let n = 0; n < 40; n++) await remember(`order ${month}-${n}`, "was for", `${n + 2} loaves on day ${n % 28 + 1}`);
      const planted = PLANTED[month]!;
      await remember(planted[0], planted[1], planted[2]);
    }
    const hits = async (value: (p: (typeof PLANTED)[number]) => string) => {
      const found: string[] = [], missed: string[] = [], sizes: number[] = [];
      for (const planted of PLANTED) {
        const rows = await recall(planted[4]);
        sizes.push(rows.length);
        (rows.some((row) => row.attribute === value(planted)) ? found : missed).push(planted[0]);
      }
      return { rate: found.length / PLANTED.length, missed, largest: Math.max(...sizes) };
    };

    const first = await hits((p) => p[2]);
    let heldOut = 0;
    for (const [index, question] of HELD_OUT.entries()) if ((await recall(question)).some((row) => row.attribute === PLANTED[index]![2])) heldOut += 1;
    for (const planted of PLANTED) await remember(planted[0], planted[1], planted[3]);
    const updated = await hits((p) => p[3]);
    let stale = 0;
    for (const planted of PLANTED) stale += (await recall(planted[4])).filter((row) => row.attribute === planted[2]).length;

    const deleted = PLANTED.slice(0, 6);
    for (const planted of deleted) {
      const id = storage.sql.exec<{ id: string }>("SELECT id FROM project_facts WHERE entity=?", planted[0]).toArray()[0]!.id;
      expect((await call("DELETE", `/${id}?role_rank=0&space_manager=1`)).status).toBe(200);
    }
    let residue = 0;
    for (const planted of deleted) residue += (await recall(planted[4])).filter((row) => row.entity === planted[0]).length;
    const historyLeft = storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM project_fact_history WHERE previous_attribute IN (${deleted.map(() => "?").join(",")})`,
      ...deleted.map((p) => p[2])).toArray()[0]!.n;

    console.log(JSON.stringify({ bench: "NMB-4", facts: 492, recall: first.rate, held_out_recall: heldOut / HELD_OUT.length, missed: first.missed, updated_recall: updated.rate,
      stale, residue, history_left: historyLeft, largest_turn: Math.max(first.largest, updated.largest) }));
    expect(first.rate).toBeGreaterThanOrEqual(0.9);
    expect(updated.rate).toBeGreaterThanOrEqual(0.9);
    expect(stale).toBe(0);
    expect(residue).toBe(0);
    expect(historyLeft).toBe(0);
    expect(Math.max(first.largest, updated.largest)).toBeLessThanOrEqual(LIMIT);
  });
});
