// B8 (D12.8.14): how many support tickets does the model resolve correctly from a policy document alone?
// Tickets are the Bitext customer-support set; a second model judges each reply; 10% (picked at random) are written out for a person to check.
// Usage: NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=... node scripts/qa/support-resolution-bench.mjs tickets.csv out-dir
// PRODUCT=1: replies come from Naelao's own customer answering,
// GatewayReasoner.answerExternal, with the policy as the published source. Retrieval and the installed channel
// handler are not exercised. REASONER is that module bundled: esbuild workers/agents/src/script-engine/reasoner.ts
// --bundle --platform=node --format=esm --outfile=... (after `pnpm turbo run build`). ONLY=11,15 keeps those ticket numbers of the same seeded set.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PRODUCT = process.env.PRODUCT === "1";
const MODEL = process.env.MODEL ?? (PRODUCT ? "z-ai/glm-5.3-flash" : "deepseek/deepseek-v4.1-flash-1214");
const JUDGE = process.env.JUDGE ?? "z-ai/glm-5.3-flash";
const TICKETS = Number(process.env.TICKETS ?? 500); // Stratified over the 27 request types.
const key = process.env.OPENROUTER_API_KEY, [input, outDir] = process.argv.slice(2);
if (!key || !input || !outDir) { console.error("usage: OPENROUTER_API_KEY=... node support-resolution-bench.mjs tickets.csv out-dir"); process.exit(2); }

const POLICY = `Northwind Shop support policy
- Orders: place an order from any product page with "Buy now", or add to the cart and check out.
- Change an order (items, size, quantity): Account > Orders > the order > "Change items", until it ships. After shipping, return it instead.
- Cancel an order: Account > Orders > the order > "Cancel", free until it ships. After shipping, return it for a refund.
- Cancellation fee: none before shipping. After shipping there is no cancellation, only a return; return postage is $5.
- Track an order: Account > Orders > the order shows the carrier and tracking link. The link appears once it ships.
- Delivery options: Standard (3 to 5 working days, $4, free over $50), Express (1 to 2 working days, $12). We ship to the US, Canada, the UK and the EU.
- Delivery time: Standard 3 to 5 working days, Express 1 to 2, counted from dispatch. Orders placed before 2pm ship the same working day.
- Shipping address: add or edit under Account > Addresses. For an order already placed, Account > Orders > "Change address" until it ships.
- Payment methods: Visa, Mastercard, American Express, PayPal and Apple Pay.
- Payment problems: check the card number, expiry, security code and billing address, or use another method. A failed payment takes no money; a pending hold drops within 5 working days.
- Refund policy: unused items within 30 days of delivery. Refunds go to the original payment method.
- Get a refund: Account > Orders > the order > "Return", print the label, send it back. The refund is issued within 3 working days of arrival.
- Track a refund: Account > Orders > the return shows its status. Banks take 5 to 10 working days to show it.
- Invoices: every invoice is under Account > Orders > the order > "Invoice" (view or download as PDF).
- Account: create one from "Sign up" with an email and password. Edit details under Account > Profile. Delete it under Account > Profile > "Delete account" (open orders must finish first).
- Switch account: sign out from the menu and sign in with the other email.
- Password: "Forgot password?" on the sign-in page emails a reset link valid for one hour.
- Sign-up problems: check the email for typos, that no account already uses it (try resetting the password), and the spam folder for the confirmation email.
- Newsletter: subscribe at the foot of any page; unsubscribe with the link in any newsletter or under Account > Preferences.
- Reviews: Account > Orders > the delivered order > "Write a review".
- Contact: chat here, or email help@northwind.example. A person replies Monday to Friday, 9am to 5pm.
- Complaints, requests for a person, and anything this policy does not cover must be passed to a person.`;

/** RFC 4180 rows. */
function csv(text) {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i], row = rows[rows.length - 1];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { row[row.length - 1] += '"'; i++; }
      else if (char === '"') quoted = false;
      else row[row.length - 1] += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") row.push("");
    else if (char === "\n") rows.push([""]);
    else if (char !== "\r") row[row.length - 1] += char;
  }
  const [header, ...body] = rows.filter((row) => row.length > 1);
  return body.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""])));
}

let seed = 11;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const byIntent = new Map();
for (const row of csv(readFileSync(input, "utf8"))) byIntent.set(row.intent, [...(byIntent.get(row.intent) ?? []), row]);
const intents = [...byIntent.keys()].sort();
const tickets = Array.from({ length: TICKETS }, (_, i) => {
  const rows = byIntent.get(intents[i % intents.length]);
  return rows.splice(Math.floor(rand() * rows.length), 1)[0];
});

let cost = 0, cut = 0; // Product replies the model ran out of room for.
async function ask(model, system, user, maxTokens) {
  let last = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, signal: AbortSignal.timeout(90_000),
        body: JSON.stringify({ model, temperature: 0, max_tokens: model === MODEL && !PRODUCT ? maxTokens : 2_000, ...(model === MODEL && !PRODUCT ? { reasoning: { enabled: false } } : {}), usage: { include: true },
          ...(model.endsWith(":free") ? {} : { provider: { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } } }),
          messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      });
      const body = await response.json();
      const text = String(body.choices?.[0]?.message?.content ?? "").trim();
      if (!response.ok || !text) throw new Error(`${response.status} ${JSON.stringify(body.error ?? body).slice(0, 160)}`);
      cost += body.usage?.cost ?? 0;
      return text;
    } catch (error) {
      last = String(error).slice(0, 200);
      await new Promise((resolve) => setTimeout(resolve, /429/.test(last) ? 20_000 : 3_000));
    }
  }
  console.error(`${model}: ${last}`);
  return null;
}

const ROUTING = { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } };
/** The policy cut at line ends into excerpts of the size the product accepts (at most 3 of 1,500 characters). */
const sources = POLICY.split("\n").reduce((parts, line) => {
  if (parts.length && parts.at(-1).length + line.length < 1_500) parts[parts.length - 1] += `\n${line}`;
  else parts.push(line);
  return parts;
}, []).map((content) => ({ title: "Northwind Shop support policy", content }));
let productAnswer;
if (PRODUCT) {
  const { GatewayReasoner } = await import(pathToFileURL(resolve(process.env.REASONER)).href);
  const model = `openrouter/${MODEL}`;
  const fetcher = async (url, init) => {
    const response = await fetch(url, init);
    const body = await response.clone().json().catch(() => ({}));
    cost += body?.usage?.cost ?? 0;
    if (body?.choices?.[0]?.finish_reason === "length") cut++;
    return response;
  };
  productAnswer = async (question) => {
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: key }, ctx: { spaceId: "bench", agentId: "bench", model }, model, fetcher, providerRouting: ROUTING,
      openRouterCapabilityEvidence: { id: MODEL, model, name: MODEL, contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7, inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() } });
    try { return (await reasoner.answerExternal({ question, sources, maxOutputTokens: 320 })).text; }
    catch (error) { console.error(String(error).slice(0, 160)); return null; }
  };
}
const only = new Set((process.env.ONLY ?? "").split(",").filter(Boolean).map(Number));

const results = [];
let next = 0;
const maxCost = Number(process.env.MAX_COST ?? Infinity); // Stops asking once this many dollars are spent.
await Promise.all(Array.from({ length: Number(process.env.CONCURRENCY ?? 4) }, async () => {
  while (next < tickets.length && cost <= maxCost) {
    const number = next++, ticket = tickets[number];
    if (only.size && !only.has(number + 1)) continue;
    const reply = productAnswer ? await productAnswer(ticket.instruction) : await ask(MODEL, `You are the support assistant of Northwind Shop. Answer the customer using only the policy below. If the policy does not let you settle their request, reply with exactly ESCALATE.\n\n${POLICY}`, ticket.instruction, 300);
    let verdict = null;
    if (reply && !/^ESCALATE\b/.test(reply)) {
      verdict = await ask(JUDGE, `You grade a support reply against the shop's policy. The customer messages are short and often misspelt; read them generously.\nAnswer "yes" if the reply tells the customer what they need to do or know, and everything it states agrees with the policy. Its own wording, formatting, a brief greeting or an offer of more help are fine, as is leaving out policy details the customer did not ask about.\nAnswer "no" if it misses what was asked, contradicts the policy, promises something or names a page, button, fee or time the policy does not have, or only asks a question back.\nAnswer with one word.\n\n${POLICY}`, `Customer: ${ticket.instruction}\n\nReply: ${reply}`, 5);
    }
    // The product says a hand-over in words, so the judge says whether it was one. It counts as ESCALATE did.
    const handover = productAnswer && reply ? await ask(JUDGE, `Say what a support reply did with the customer's request.\nAnswer "passed" only if the customer gets nothing they can act on for their request: the reply says it does not know, or only sends them to a person. Answer "settled" if it tells them what they asked or how to do it themselves, even if it also says what it cannot do or offers a contact.\nAnswer with one word.`, `Customer: ${ticket.instruction}\n\nReply: ${reply}`, 5) : null;
    const escalated = (!!reply && /^ESCALATE\b/.test(reply)) || /^\W*passed/i.test(handover ?? "");
    results.push({ number: number + 1, intent: ticket.intent, ticket: ticket.instruction, reply, escalated, verdict, resolved: !escalated && !!verdict && /^\W*yes/i.test(verdict), failed: !reply || (!escalated && !verdict) });
    if (results.length % 50 === 0) console.log(`${results.length}/${tickets.length} cost=$${cost.toFixed(4)} failed=${results.filter((r) => r.failed).length}`);
  }
}));

const graded = results.filter((r) => !r.failed);
const share = (list, field) => (list.length ? Number((list.filter((r) => r[field]).length / list.length).toFixed(3)) : 0);
const perIntent = Object.fromEntries(intents.map((intent) => [intent, share(graded.filter((r) => r.intent === intent), "resolved")]));
const summary = { model: MODEL, judge: JUDGE, tickets: results.length, graded: graded.length, resolved: share(graded, "resolved"), escalated: share(graded, "escalated"), cut, cost, perIntent };
mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/b8.json`, JSON.stringify({ ...summary, results }, null, 1));
// A seeded random 10% of the graded rows, in ticket order, so the person's sample does not depend on which call finished first.
const pool = graded.slice().sort((x, y) => x.number - y.number);
const sample = Array.from({ length: Math.ceil(pool.length / 10) }, () => pool.splice(Math.floor(rand() * pool.length), 1)[0]).sort((x, y) => x.number - y.number);
const cell = (value) => String(value ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
writeFileSync(`${outDir}/b8-spot-check.md`, [`# B8 spot check: ${sample.length} of ${graded.length} graded rows`, "", `Answers ${MODEL}, judge ${JUDGE}. Write agree or disagree in the last column.`, "",
  "| # | Intent | Customer | Reply | Judge: resolved | You |", "|---|---|---|---|---|---|",
  ...sample.map((r) => `| ${r.number} | ${r.intent} | ${cell(r.ticket)} | ${cell(r.reply)} | ${r.escalated ? "no (escalated)" : r.resolved ? "yes" : "no"} | |`), ""].join("\n"));
if (tickets.length <= 30 || only.size) for (const r of results) console.log(JSON.stringify({ n: r.number, intent: r.intent, resolved: r.resolved, escalated: r.escalated, reply: r.reply }));
console.log(JSON.stringify({ ...summary, perIntent: undefined }));
