import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeWorker, workerLogFacts } from "./sanitize-worker-tail.mjs";

const resumeMissing = {
  outcome: "ok", scriptName: "naelao-agents-staging", entrypoint: "NaelaoAgentDO", eventTimestamp: 1765650000000,
  exceptions: [],
  logs: [{ level: "error", message: [JSON.stringify({ event: "approval_resume_target_missing", approvalId: "5f2d7055-20db-4781-96cb-88357b5c7848", reason: "no suspended run for this approval" })] }],
  event: { request: { method: "POST", url: "http://agent-do/script/resume" }, response: { status: 200 } },
};
const chatTurn = {
  outcome: "ok", scriptName: "naelao-agents-staging",
  logs: [{ level: "log", message: ["user said: my secret plan"] }],
  event: { request: { method: "POST", url: "https://api.example/v1/spaces/5f2d7055-20db-4781-96cb-88357b5c7848/chat" }, response: { status: 200 } },
};

test("keeps resume events with names and a scrubbed reason, never ids", () => {
  const [m, ...rest] = summarizeWorker([resumeMissing, chatTurn]);
  assert.equal(rest.length, 0);
  assert.equal(m.path, "/script/resume");
  assert.equal(m.entrypoint, "NaelaoAgentDO");
  assert.deepEqual(m.log_facts, [{ event: "approval_resume_target_missing", reason: "no suspended run for this approval" }]);
  const text = JSON.stringify(m);
  assert.equal(text.includes("5f2d7055"), false);
});

test("drops unrelated invocations and plain-text logs", () => {
  assert.deepEqual(summarizeWorker([chatTurn]), []);
  assert.equal(workerLogFacts(chatTurn.logs).facts.length, 0);
});

test("keeps an invocation that threw even on an unrelated path, with the message scrubbed", () => {
  const thrown = { ...chatTurn, exceptions: [{ name: "TypeError", message: "bad id 5f2d7055-20db-4781-96cb-88357b5c7848 for a@b.co" }] };
  const [m] = summarizeWorker([thrown]);
  assert.equal(m.exceptions[0].name, "TypeError");
  assert.equal(m.exceptions[0].message.includes("5f2d7055"), false);
  assert.equal(m.exceptions[0].message.includes("a@b.co"), false);
});
