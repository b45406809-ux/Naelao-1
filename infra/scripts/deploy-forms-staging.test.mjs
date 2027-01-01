import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareForms } from "./deploy-forms-staging.mjs";
import forms from "../../apps/forms/public/_worker.js";

const env = { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" };
const reply = (result, status = 200) => new Response(JSON.stringify({ success: status < 400, result }), { status });
const cloud = (overrides = {}) => async (url, init = {}) => {
  const path = String(url).split("/accounts/a")[1].split("?")[0], key = `${init.method ?? "GET"} ${path}`;
  if (overrides[key]) return overrides[key]();
  if (path.startsWith("/pages/projects")) return reply({ subdomain: "naelao-forms-staging.pages.dev" });
  if (key === "GET /challenges/widgets") return reply([]);
  return reply({ sitekey: "site-1", secret: "secret-1", domains: ["naelao-forms-staging.pages.dev"] });
};

test("creates the project and widget, and never puts a key in a note", async () => {
  const made = await prepareForms(env, cloud({ "GET /pages/projects/naelao-forms-staging": () => reply(null, 404) }));
  assert.deepEqual(made.keys, { site: "site-1", secret: "secret-1" });
  assert.equal(made.notes.join(), "");
});

test("sets no key when the token cannot manage Turnstile or the address differs", async () => {
  const refused = await prepareForms(env, cloud({ "GET /challenges/widgets": () => reply(null, 403) }));
  assert.equal(refused.keys, null);
  assert.equal(refused.project, true);
  const moved = await prepareForms(env, cloud({ "GET /pages/projects/naelao-forms-staging": () => reply({ subdomain: "naelao-forms-staging-x1.pages.dev" }) }));
  assert.equal(moved.keys, null);
});

test("the forms address forwards only a form path, without cookies or identity headers", async () => {
  let seen;
  const binding = { SPACES: { fetch: async (request) => { seen = request; return new Response("ok", { headers: { "set-cookie": "a=1" } }); } } };
  const key = "a".repeat(32);
  const answer = await forms.fetch(new Request(`https://x/f/${key}`, { method: "POST", body: "a=1", headers: { origin: "https://x", cookie: "s=1", "x-naelao-tenant-id": "t", authorization: "Bearer z" } }), binding);
  assert.equal(new URL(seen.url).pathname, `/public-forms/${key}`);
  assert.deepEqual([...seen.headers.keys()].sort(), ["content-type", "origin"]);
  assert.equal(answer.headers.get("set-cookie"), null);
  for (const path of ["/", "/spaces/s", "/f/short", `/f/${key}/x`]) assert.equal((await forms.fetch(new Request(`https://x${path}`), binding)).status, 404);
});
