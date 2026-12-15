import { test } from "node:test";
import assert from "node:assert/strict";
import { qaAddress, qaPassword, redact, envBlock, QA_ADDRESS_DOMAIN, QA_FALLBACK_DOMAIN } from "./qa-accounts.mjs";

test("address follows qa+<suite>-<UTC>-<n>@example.com", () => {
  const when = new Date(Date.UTC(2026, 11, 13, 9, 5, 7));
  assert.equal(qaAddress({ suite: "w0-signup", when, n: 2 }), "qa+w0-signup-20261213T090507Z-2@example.com");
});

test("address refuses a real-looking domain and bad suite names", () => {
  assert.throws(() => qaAddress({ suite: "x", domain: "gmail.com" }), /not approved/);
  assert.throws(() => qaAddress({ suite: "Bad Suite" }), /suite/);
  assert.throws(() => qaAddress({ suite: "x", n: 0 }), /n must/);
});

test("fallback domain is the approved reserved one", () => {
  assert.equal(qaAddress({ suite: "x", domain: QA_FALLBACK_DOMAIN }).endsWith("@example.invalid"), true);
  assert.equal(QA_ADDRESS_DOMAIN, "example.com");
});

test("password is 24 chars with each class present and no ambiguous letters", () => {
  const p = qaPassword();
  assert.equal(p.length, 24);
  assert.match(p, /[a-z]/);
  assert.match(p, /[A-Z]/);
  assert.match(p, /[2-9]/);
  assert.match(p, /[!#%+=?@]/);
  assert.doesNotMatch(p, /[0O1lI]/);
});

test("passwords differ between calls", () => {
  assert.notEqual(qaPassword(), qaPassword());
});

test("redact hides secret-looking keys and query values, keeps the rest", () => {
  const out = redact({ email: "a@example.com", password: "hunter2", nested: { authToken: "t", id: "ok" }, url: "https://x/?password=abc&k=1" });
  assert.deepEqual(out, { email: "a@example.com", password: "[redacted]", nested: { authToken: "[redacted]", id: "ok" }, url: "https://x/?password=[redacted]&k=1" });
});

test("env block writes names and values only to the block it returns", () => {
  const block = envBlock(1, { email: "e@example.com", password: "pw", accountId: "acct-1" });
  assert.match(block, /^QA_ACCOUNT_1_PASSWORD=pw$/m);
  assert.match(block, /^QA_ACCOUNT_1_ID=acct-1$/m);
});
