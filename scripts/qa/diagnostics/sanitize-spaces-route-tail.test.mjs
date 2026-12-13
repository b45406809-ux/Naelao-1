import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonStream, pathShape, scrubMessage, summarize } from "./sanitize-spaces-route-tail.mjs";

const doEvent = {
  outcome: "ok", scriptName: "naelao-spaces-staging", entrypoint: "SpaceDO", eventTimestamp: 1765650000000,
  exceptions: [],
  logs: [{ message: [JSON.stringify({ event: "space_do_group_workspace_authority_started", request_id: "secret-req" })] }],
  event: { request: { method: "POST", url: "http://space-do/sessions/5f2d7055-20db-4781-96cb-88357b5c7848/group-workspace-authority" }, response: { status: 200 } },
};
const otherEvent = { outcome: "ok", scriptName: "naelao-spaces-staging", event: { request: { method: "GET", url: "https://x.example/health" }, response: { status: 200 } } };

test("parses pretty-printed and single-line JSON values from one stream", () => {
  const text = `${JSON.stringify(otherEvent, null, 2)}\nnoise line\n${JSON.stringify(doEvent)}\n{"a":"brace } in string"}`;
  const values = parseJsonStream(text);
  assert.equal(values.length, 3);
  assert.equal(values[2].a, "brace } in string");
});

test("keeps only authority-path events with shape-only facts", () => {
  const { matches, hosts } = summarize([doEvent, otherEvent]);
  assert.equal(matches.length, 1);
  const [m] = matches;
  assert.equal(m.path, "/sessions/:id/group-workspace-authority");
  assert.equal(m.entrypoint, "SpaceDO");
  assert.deepEqual(m.exceptions, []);
  assert.equal(m.status, 200);
  assert.deepEqual(m.log_facts, ["event=space_do_group_workspace_authority_started"]);
  assert.equal(JSON.stringify(m).includes("secret-req"), false);
  assert.equal(JSON.stringify(m).includes("5f2d7055"), false);
  assert.equal(hosts["space-do"], 1);
});

test("replaces ids and odd segments in paths", () => {
  assert.equal(pathShape("/internal/spaces/c03d87a4-1165-403d-bd2a-76c7d07e713b/sessions/abc"), "/internal/spaces/:id/sessions/abc");
  assert.equal(pathShape("/x/a%20b"), "/x/:seg");
});

test("scrubs exception messages but keeps the SQL error shape, and filters by path", () => {
  const msg = scrubMessage("D1_ERROR: product_account_security_outbox_missing: SQLITE_CONSTRAINT for qa+x@example.com 5f2d7055-20db-4781-96cb-88357b5c7848 nps_abcdefghijklmnopqrstuvwxyz123456");
  assert.match(msg, /D1_ERROR: product_account_security_outbox_missing: SQLITE_CONSTRAINT/);
  assert.equal(/@|5f2d7055|nps_/.test(msg), false);
  const logout = { outcome: "exception", scriptName: "naelao-spaces-staging", exceptions: [{ name: "Error", message: "D1_ERROR: boom" }],
    event: { request: { method: "POST", url: "https://spaces/spaces/p1/end-users/logout" }, response: { status: 500 } } };
  const { matches } = summarize([logout], "end-users/logout");
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].exceptions, [{ name: "Error", message: "D1_ERROR: boom" }]);
});
