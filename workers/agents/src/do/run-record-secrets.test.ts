// P30.08: secrets must not be saved in run records. Every value here is made up.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

// Built from pieces so that secret scanners do not mistake them for real keys.
const made = (...parts: string[]) => parts.join("");
const SECRETS = {
  openrouter: made("sk-or-", "v1-", "f".repeat(48)),
  github: made("gh", "p_", "A1b2C3d4".repeat(5)),
  aws: made("AKIA", "MADEUPMADEUP1234"),
  naelao: made("nk_", "test_", "Z9y8X7w6".repeat(5)),
  bearer: "madeup-bearer-4f9a8b7c6d5e",
  password: "madeup-Passw0rd-91",
  cookie: "madeup-session-77aa88bb99",
  urlToken: "madeup-query-token-31415",
  platform: "madeup-platform-secret-value",
};

const trace = [
  { seq: 0, ts: 1, phase: "run", name: "page.fetch", ok: true,
    params: { url: `https://example.test/a?access_token=${SECRETS.urlToken}&q=1`, headers: { Authorization: `Bearer ${SECRETS.bearer}`, Cookie: `sid=${SECRETS.cookie}` } },
    output: JSON.stringify({ password: SECRETS.password, key: SECRETS.github }) },
  { seq: 1, ts: 2, phase: "run", name: "Bash", ok: true,
    params: { command: `curl -H "Authorization: Bearer ${SECRETS.bearer}" https://example.test` },
    output: `AWS_ACCESS_KEY_ID=${SECRETS.aws}\nDB_PASSWORD=${SECRETS.password}\n${SECRETS.naelao}\n${SECRETS.platform}` },
  { seq: 2, ts: 3, phase: "run", name: "api.call", ok: false, detail: `401 bad key ${SECRETS.openrouter}`,
    narration: `Trying key ${SECRETS.openrouter}`, thinking: `The key is ${SECRETS.openrouter}`, message: `Using ${SECRETS.github}` },
];

afterEach(() => vi.restoreAllMocks());

async function setup() {
  const storage = createDOStorage();
  const sent: string[] = [];
  const spaces = { fetch: async (request: Request) => { sent.push(await request.text()); return Response.json({ ok: true }); } };
  const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" }, waitUntil: () => undefined } as never,
    { PLATFORM_SECRET: SECRETS.platform, SPACES_WORKER: spaces } as never);
  const internals = agent as unknown as {
    ensureInit(): void;
    openDurableRun(runId: string, sessionId: string): void;
    persistRunTrace(runId: string, tenantId: string, steps: unknown[]): void;
    buildLiveProgressReporter(runId: string, sessionId: string): (step: Record<string, unknown>) => void;
    finishLiveRun(runId: string, terminal: Record<string, unknown>): void;
    logAgentActivity(spaceId: string, tenantId: string, agentId: string, type: string, opts: Record<string, unknown>): Promise<void>;
  };
  internals.ensureInit();
  const dump = (table: string) => JSON.stringify(storage.sql.exec(`SELECT * FROM ${table}`).toArray());
  return { internals, dump, sent };
}

const leaked = (text: string) => Object.entries(SECRETS).filter(([, value]) => text.includes(value)).map(([name]) => name);

describe("run records hold no secrets", () => {
  it("finished steps, their log line and activity", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => { logged.push(String(line)); });
    const { internals, dump, sent } = await setup();
    internals.persistRunTrace("r1", "t1", structuredClone(trace));
    await internals.logAgentActivity("s1", "t1", "a1", "run_failed", { summary: `failed with ${SECRETS.openrouter}` });
    expect(leaked(dump("run_traces")), "run_traces").toEqual([]);
    expect(leaked(logged.join()), "worker log").toEqual([]);
    expect(leaked(sent.join()), "activity log").toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("steps saved while the run is going, and its error", async () => {
    const { internals, dump } = await setup();
    const progress = internals.buildLiveProgressReporter("r2", "session-a");
    for (const { seq: _seq, ts: _ts, ...step } of structuredClone(trace)) progress(step);
    internals.finishLiveRun("r2", { status: "failed", error: `upstream refused ${SECRETS.openrouter}` });
    expect(leaked(dump("run_stream")), "run_stream").toEqual([]);
    expect(leaked(dump("run_state")), "run_state").toEqual([]);
  });

  it("leaves what the run itself holds unchanged", async () => {
    const { internals } = await setup();
    const steps = structuredClone(trace);
    internals.persistRunTrace("r3", "t1", steps);
    const progress = internals.buildLiveProgressReporter("r3", "session-a");
    const live = structuredClone(trace[1]!);
    progress(live);
    expect(steps).toEqual(trace);
    expect(live).toEqual(trace[1]);
    const inMemory = (internals as unknown as { liveRuns: Map<string, unknown> }).liveRuns.get("r3");
    expect(JSON.stringify(inMemory)).toContain(SECRETS.password);
  });
});
