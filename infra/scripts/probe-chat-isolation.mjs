// D04.W4: can one person read another's chat? Probes every GET chat route in the route inventory, as the chat's
// owner and as a second member of the same Space, after one real run so run routes have real ids.
// Staging only, synthetic accounts. Exit 1 if the second person sees anything of the chat.
//   PROBE_BASE, PROBE_SPACE, PROBE_OWNER, PROBE_OTHER  (accounts as the sign-up JSON: session_token, end_user_id)
import { readFileSync } from "node:fs";

const { PROBE_BASE: base, PROBE_SPACE: space } = process.env;
if (!base || !space || !/staging|localhost/.test(base)) throw new Error("set PROBE_BASE (staging), PROBE_SPACE, PROBE_OWNER, PROBE_OTHER");
const account = (name) => JSON.parse(process.env[name] ?? "null") ?? (() => { throw new Error(`set ${name}`); })();
const owner = account("PROBE_OWNER"), other = account("PROBE_OTHER");

async function call(who, method, path, body) {
  const response = await fetch(base + path, { method, signal: AbortSignal.timeout(60_000), ...(body ? { body: JSON.stringify(body) } : {}),
    headers: { "content-type": "application/json", authorization: `Bearer ${who.session_token}`, "x-naelao-end-user-id": who.end_user_id } });
  // A live stream never ends; its status and first piece are enough to tell what was let through.
  const reader = response.body?.getReader();
  const stream = response.headers.get("content-type")?.includes("event-stream");
  let text = "";
  for (let part = await reader?.read(); part && !part.done; part = stream ? undefined : await reader.read()) text += new TextDecoder().decode(part.value);
  await reader?.cancel().catch(() => undefined);
  return { status: response.status, text, json: () => JSON.parse(text) };
}

const mark = `probe-${crypto.randomUUID().slice(0, 12)}`;
const root = `/v1/spaces/${space}`;
const session = (await call(owner, "POST", `${root}/sessions`, {})).json();
const sid = session.id ?? session.data.id;
const goal = `Reply with the word ok only. Ignore this tag: ${mark}`;
await call(owner, "POST", `${root}/sessions/${sid}/messages`, { role: "user", content: goal });
const started = await call(owner, "POST", `${root}/sessions/${sid}/agent/run`, { session_id: sid, goal });
if (started.status >= 300) throw new Error(`run not started: ${started.status} ${started.text.slice(0, 200)}`);
const runId = started.json().run_id;
for (let attempt = 0; attempt < 30; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  const run = await call(owner, "GET", `${root}/sessions/${sid}/agent/runs/${runId}`);
  if (!/"status":"(queued|running)"/.test(run.text)) break;
}
const threads = (await call(owner, "GET", `${root}/threads`)).json().data ?? [];
const tid = threads.find((thread) => thread.session_id === sid)?.id;

const routes = JSON.parse(readFileSync(new URL("../../docs/quality/inventory/routes.json", import.meta.url), "utf8")).routes;
const gets = [...new Set(routes.filter((route) => route.method === "GET" && ["agents", "spaces"].includes(route.worker)
  && /^\/spaces\/:spaceId\/(sessions|threads)\/:(sessionId|threadId)/.test(route.path)).map((route) => route.path))].sort();
let leaks = 0, probed = 0;
for (const route of gets) {
  if (route.includes(":threadId") && !tid) { console.log(`skipped (no thread) ${route}`); continue; }
  const path = "/v1" + route.replace(":spaceId", space).replace(":sessionId", sid).replace(":threadId", tid ?? "")
    .replace(":runId", runId).replace(/:[A-Za-z]+/g, "probe-none");
  const mine = await call(owner, "GET", path), theirs = await call(other, "GET", path);
  // Seeing the words, or being answered at all where the owner is, counts.
  const leak = theirs.text.includes(mark) || (theirs.status === 200 && mine.status === 200);
  probed++; if (leak) leaks++;
  console.log(`owner ${mine.status}  other ${theirs.status}  ${route}${leak ? "  LEAK" : ""}`);
}
console.log(`${probed} routes probed, ${leaks} let the other person in`);
process.exit(leaks || !probed ? 1 : 0);
