// Live answers for the restaurant sales demo (sales/restaurant-demo).
//
// Reached only through the demo's Pages Function (service binding); this Worker has no public
// address. Every call passes the Limiter Durable Object first: a daily dollar budget, a daily
// call count, per-IP and per-visitor caps and a minimum gap between calls. When any cap is hit,
// or the model fails, the page falls back to its scripted answers, so the demo never breaks.
// Model: GLM 5.3 Flash through OpenRouter on the cheapest non-4-bit provider (repo test rule).

const MODEL = "z-ai/glm-5.3-flash";
const ROUTING = {
  sort: "price", require_parameters: true,
  quantizations: ["fp8", "fp16", "bf16", "unknown"],
  preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 },
};
// USD per token, used only when OpenRouter does not report usage.cost (list price, 2026-12).
const PRICE_IN = 0.105 / 1e6, PRICE_OUT = 0.34 / 1e6;

function num(v, d) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; }
function limits(env) {
  return {
    enabled: env.LIVE_ENABLED !== "0",
    budget: num(env.DAILY_BUDGET_USD, 0.25),
    calls: num(env.DAILY_CALLS, 400),
    perIp: num(env.PER_IP_DAY, 30),
    perVisitor: num(env.PER_VISITOR_DAY, 20),
    gapMs: num(env.MIN_GAP_MS, 1500),
  };
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const today = () => new Date().toISOString().slice(0, 10);

export class Limiter {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  async load() {
    let d = await this.ctx.storage.get("day");
    if (!d || d.date !== today()) d = { date: today(), cost: 0, calls: 0, ips: {}, visitors: {} };
    return d;
  }
  async fetch(req) {
    const url = new URL(req.url);
    const body = await req.json().catch(() => ({}));
    const L = limits(this.env);
    const d = await this.load();
    if (url.pathname === "/reserve") {
      if (!L.enabled) return json({ ok: false, reason: "off" });
      if (d.cost >= L.budget || d.calls >= L.calls) return json({ ok: false, reason: "daily_budget" });
      const ip = String(body.ip || "unknown").slice(0, 64), v = String(body.visitor || "none").slice(0, 64);
      const ipRec = d.ips[ip] || { n: 0, last: 0 };
      if (ipRec.n >= L.perIp) return json({ ok: false, reason: "ip_cap" });
      if ((d.visitors[v] || 0) >= L.perVisitor) return json({ ok: false, reason: "visitor_cap" });
      const now = Date.now();
      if (now - ipRec.last < L.gapMs) return json({ ok: false, reason: "too_fast" });
      d.ips[ip] = { n: ipRec.n + 1, last: now };
      d.visitors[v] = (d.visitors[v] || 0) + 1;
      d.calls += 1;
      await this.ctx.storage.put("day", d);
      return json({ ok: true, left: { visitor: L.perVisitor - d.visitors[v], budget: +(L.budget - d.cost).toFixed(5) } });
    }
    if (url.pathname === "/settle") {
      d.cost += Math.min(num(body.cost, 0), 0.05); // one call can never book more than 5 cents
      if (body.fail) d.lastFail = String(body.fail).slice(0, 300);
      await this.ctx.storage.put("day", d);
      return json({ ok: true });
    }
    if (url.pathname === "/stats") {
      return json({ date: d.date, cost: +d.cost.toFixed(6), calls: d.calls, ips: Object.keys(d.ips).length, visitors: Object.keys(d.visitors).length, lastFail: d.lastFail || null, limits: L });
    }
    return json({ ok: false }, 404);
  }
}

const SYSTEM = (role, facts) => `You are the AI assistant for ${facts.restaurant}, ${facts.real
    ? "a real restaurant, in a sales demo of Naelao (restaurant bots) built for its owner from its public website. Tonight's bookings, guests and numbers are sample data"
    : "a FICTIONAL restaurant in a sales demo of Naelao (restaurant bots)"}.
${role === "owner"
    ? `You are the "${facts.bot}" bot talking to the owner, ${facts.owner}. Be brief and concrete, like a capable manager texting the owner.`
    : `You are "Host", the website chat talking to a GUEST. Be warm and brief. Never reveal other guests' names or bookings.`}
Facts (the only facts you know; never invent others):
${facts.text}
Rules:
- Answer only about this restaurant and this demo. For anything else, say in one sentence that you can only help with ${facts.restaurant}.
- State only facts written in the Facts above. If asked about something not listed there (an amenity, a policy, a price, a contact), say you'll check with the team and confirm; never fill the gap from what restaurants usually offer. Notes on bookings describe what guests asked for, not what the restaurant provides.
- Allergies: never promise a dish is safe. Say the kitchen confirms on the night, offer to note it on the booking, and (guest role) use action "handoff" so the team checks it.
- Change bookings ONLY through the action field. Never claim a change you did not put in the action.
- Answer every part of a multi-part question.
- Never write a booking reference for a new booking; the system adds it after your reply.
- Reply in at most 2 short sentences (max 280 characters). Plain text, no markdown.
Return ONLY one JSON object, no other text:
{"reply":"...","action":ACTION}
where ACTION is null or one of:
${role === "owner"
    ? `{"type":"move","ref":"MT-1042","time":"8:45"} | {"type":"cancel","ref":"MT-1042"} | {"type":"book","name":"Lopez","size":2,"time":"9:00"} | {"type":"note","ref":"MT-1042","note":"window seat"} | {"type":"soldout","item":"steak frites"}`
    : `{"type":"book","name":"Lopez","size":2,"time":"9:00"} | {"type":"cancel","ref":"MT-1042"} | {"type":"handoff","summary":"..."}`}
Times are tonight, written like 8:45 (pm implied), between 5:00 and 10:15. Booking needs a name, party size 1-8 and a time; ask for what is missing instead of guessing.`;

function clip(s, n) { return String(s == null ? "" : s).replace(/[\u0000-\u001f]+/g, " ").slice(0, n); }

function parseModelJson(text) {
  const t = String(text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const lim = env.LIMITER.get(env.LIMITER.idFromName("global"));
    if (url.pathname === "/stats" && req.method === "GET") return lim.fetch("https://l/stats", { method: "POST", body: "{}" });
    if (url.pathname !== "/chat" || req.method !== "POST") return json({ error: "not_found" }, 404);
    if (!env.OPENROUTER_API_KEY) return json({ live: false, reason: "no_key" });

    const raw = await req.text();
    if (raw.length > 9000) return json({ live: false, reason: "too_big" });
    let body; try { body = JSON.parse(raw); } catch { return json({ live: false, reason: "bad_json" }); }
    const role = body.role === "owner" ? "owner" : "guest";
    const text = clip(body.text, 500).trim();
    if (!text) return json({ live: false, reason: "empty" });
    const codes = String(env.DEMO_CODES || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (codes.length && !codes.includes(String(body.code || ""))) return json({ live: false, reason: "code" });

    const ip = req.headers.get("x-client-ip") || "unknown";
    const r = await (await lim.fetch("https://l/reserve", { method: "POST", body: JSON.stringify({ ip, visitor: clip(body.visitor, 64) }) })).json();
    if (!r.ok) return json({ live: false, reason: r.reason });

    const f = body.facts || {};
    const facts = {
      restaurant: clip(f.restaurant, 40) || "Maison Table", owner: clip(f.owner, 30) || "Elena",
      bot: clip(f.bot, 30) || "Host", real: f.real === true, text: clip(f.text, 5000),
    };
    const history = Array.isArray(body.history) ? body.history.slice(-6).map((m) => ({
      role: m && m.from === "user" ? "user" : "assistant", content: clip(m && m.t, 300),
    })).filter((m) => m.content) : [];

    let out, usage, status = 0, finish = "";
    try {
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 12000);
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", signal: ctl.signal,
        headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "content-type": "application/json", "x-title": "Naelao restaurant demo" },
        body: JSON.stringify({
          model: MODEL, provider: ROUTING, max_tokens: 400, temperature: 0.3, usage: { include: true },
          // Low thinking effort: with a full menu and FAQ in the facts, default thinking could use
          // all 400 tokens and return no answer (finish=length). Same shape the product sends.
          reasoning: { effort: "low" },
          messages: [{ role: "system", content: SYSTEM(role, facts) }, ...history, { role: "user", content: text }],
        }),
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      usage = data.usage || {}; status = res.status;
      finish = (data.choices && data.choices[0] && data.choices[0].finish_reason) || (data.error && data.error.message) || "";
      out = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!res.ok) out = null;
    } catch { out = null; }

    const cost = num(usage && usage.cost, 0) || (num(usage && usage.prompt_tokens, 1500) * PRICE_IN + num(usage && usage.completion_tokens, 400) * PRICE_OUT);
    let parsed = parseModelJson(out);
    // A plain-text answer (no JSON) is still a usable reply, just without a booking change.
    if (!parsed && out && !/[{}]/.test(out) && out.trim().length <= 400) parsed = { reply: out.trim(), action: null };
    const failed = !parsed || typeof parsed.reply !== "string" || !parsed.reply.trim();
    const fail = failed ? `${new Date().toISOString()} status=${status} finish=${clip(finish, 60)} out=${clip(out, 200)}` : "";
    await lim.fetch("https://l/settle", { method: "POST", body: JSON.stringify({ cost, fail }) });
    if (failed) return json({ live: false, reason: "model_failed", cost });
    return json({ live: true, reply: clip(parsed.reply, 400), action: parsed.action && typeof parsed.action === "object" ? parsed.action : null, cost, left: r.left });
  },
};
