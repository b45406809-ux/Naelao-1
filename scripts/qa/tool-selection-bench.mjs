// B2 (D11.8.14): does the model pick the right tool with 20, 100 and 500 tools? Above 30 tools it searches first,
// using the product's own search (workers/mcp-hub/src/tool-search.ts) and picks from the best 10.
// Usage: NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=... node --experimental-strip-types scripts/qa/tool-selection-bench.mjs out.json
import { writeFileSync } from "node:fs";
import { disclosureForTools } from "../../workers/mcp-hub/src/tool-search.ts";
import { rankToolsByMeaning } from "../../workers/agents/src/script-engine/tool-ranking.ts";

const MODEL = process.env.MODEL ?? "deepseek/deepseek-v4.1-flash-1214";
const TASKS = Number(process.env.TASKS ?? 200);
const key = process.env.OPENROUTER_API_KEY, output = process.argv[2];
if (!key || !output) { console.error("usage: OPENROUTER_API_KEY=... node tool-selection-bench.mjs out.json"); process.exit(2); }

// One large business app: [tool word, how a person says it].
const objects = [["invoice", "bill"], ["contact", "person in the address book"], ["deal", "sales opportunity"], ["ticket", "support case"],
  ["project", "piece of client work"], ["task", "to-do"], ["event", "calendar entry"], ["campaign", "marketing push"], ["product", "item we sell"],
  ["order", "purchase a customer made"], ["refund", "money-back request"], ["subscription", "recurring plan"], ["coupon", "discount code"],
  ["employee", "staff member"], ["timesheet", "record of hours worked"], ["expense", "business cost claim"], ["vendor", "supplier"],
  ["shipment", "parcel on its way"], ["warehouse", "storage site"], ["report", "summary of figures"], ["form", "questionnaire"],
  ["webhook", "automatic callback"], ["tag", "label"], ["note", "written remark"], ["file", "attachment"], ["folder", "directory"],
  ["message", "chat post"], ["channel", "discussion room"], ["meeting", "video call"], ["contract", "signed agreement"],
  ["quote", "price estimate"], ["payment", "money received"], ["payout", "transfer to our bank"], ["lead", "possible customer"],
  ["segment", "audience group"], ["template", "reusable layout"], ["workflow", "automation"], ["role", "permission set"],
  ["goal", "target"], ["article", "help centre page"], ["review", "customer rating"], ["booking", "reservation"]];
const verbs = [["create", "add a new", "Creates a new"], ["get", "show me one specific", "Returns one"], ["list", "show every", "Lists all"],
  ["update", "change details of a", "Edits an existing"], ["delete", "get rid of for good a", "Deletes a"], ["search", "find, by keyword, any matching", "Searches by text for a"],
  ["archive", "put away, keeping it, a", "Archives a"], ["restore", "bring back an archived", "Restores an archived"], ["export", "download as a spreadsheet the", "Exports to CSV the"],
  ["duplicate", "make a copy of a", "Clones a"], ["assign", "hand over to a teammate a", "Sets the owner of a"], ["comment", "leave a remark on a", "Adds a comment to a"]];
const catalogue = [];
for (const [object, said] of objects) for (const [verb, asked, does] of verbs)
  catalogue.push({ name: `${verb}_${object}`, description: `${does} ${object} record in the workspace.`, said: `I need to ${asked} ${said}.` });

let seed = 7;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const shuffled = (list) => list.map((item) => [rand(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
const targets = shuffled(catalogue).slice(0, TASKS);
const strip = ({ name, description }) => ({ name, description });
/** The target, its look-alikes (same record type or same action) and random others, up to `size`. */
function toolsFor(target, size) {
  if (size >= catalogue.length) return catalogue.map(strip);
  const [verb, object] = target.name.split("_");
  const near = shuffled(catalogue.filter((t) => t !== target && (t.name.endsWith(`_${object}`) || t.name.startsWith(`${verb}_`)))).slice(0, Math.floor(size / 2));
  const rest = shuffled(catalogue.filter((t) => t !== target && !near.includes(t))).slice(0, size - 1 - near.length);
  return shuffled([target, ...near, ...rest]).map(strip);
}

let cost = 0, calls = 0, failures = 0;
async function ask(system, user) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 100, reasoning: { enabled: false }, usage: { include: true },
          provider: { sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 } },
          messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(`${response.status} ${JSON.stringify(body).slice(0, 200)}`);
      calls++;
      cost += body.usage?.cost ?? 0;
      return String(body.choices?.[0]?.message?.content ?? "").trim();
    } catch (error) {
      if (attempt === 2) { failures++; console.error(String(error).slice(0, 200)); }
    }
  }
  return "";
}
async function embed(input) {
  const response = await fetch("https://openrouter.ai/api/v1/embeddings", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model: "baai/bge-m3", input }) });
  const body = await response.json();
  if (!response.ok) throw new Error(`embeddings ${response.status}`);
  cost += body.usage?.cost ?? 0;
  return body.data.sort((a, b) => a.index - b.index).map((row) => row.embedding);
}
const pick = (tools, task, others = []) => ask(`Pick the one tool that does what the user asks. Reply with its exact name only.\n\nTools:\n${tools.map((t) => `${t.name}: ${t.description}`).join("\n")}${others.length ? `\n\nOther tools (names only):\n${others.join(", ")}` : ""}`, task)
  .then((text) => text.replace(/[`*."']/g, "").split(/\s/)[0]);

async function run(size) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < targets.length) {
      const target = targets[next++];
      const tools = toolsFor(target, size);
      let offered = tools, others = [], query = null;
      if (tools.length > 30) {
        query = await ask(`You use an app with ${tools.length} tools and can only see them by searching tool names and descriptions. Reply with search keywords: the action and the thing, each with a few synonyms (for example "add create new lead contact prospect"), because apps name things differently. Keywords only.`, target.said);
        // RANK=words measures the hub's word matching, which the product falls back to.
        const found = process.env.RANK === "words" ? disclosureForTools(tools, query) : await rankToolsByMeaning(tools, query, embed);
        offered = found.tools.length && found.disclosure === "search" ? found.tools : [];
        others = found.other_names ?? tools.map((t) => t.name);
      }
      const found = offered.some((t) => t.name === target.name);
      const chosen = await pick(offered, target.said, others);
      results.push({ task: target.said, expected: target.name, chosen, query, found, correct: chosen === target.name });
    }
  }));
  const share = (field) => Number((results.filter((r) => r[field]).length / results.length).toFixed(3));
  return { tools: Math.min(size, catalogue.length), tasks: results.length, top1: share("correct"), inSearchResults: share("found"), results };
}

const runs = [];
for (const size of [20, 100, catalogue.length]) {
  const result = await run(size);
  runs.push(result);
  console.log(`tools=${result.tools} top1=${result.top1} found=${result.inSearchResults} calls=${calls} cost=$${cost.toFixed(4)} failed=${failures}`);
}
writeFileSync(output, JSON.stringify({ model: MODEL, calls, cost, failures, runs }, null, 1));
