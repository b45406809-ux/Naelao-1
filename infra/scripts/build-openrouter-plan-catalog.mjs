#!/usr/bin/env node
// Regenerates packages/billing-core/src/openrouter-plan-catalog.data.ts from the PUBLIC OpenRouter
// catalog (no key needed). Selection rule per plan (documented in
// docs/research/openrouter-model-catalog-2026-11.md):
//   candidates = tool-capable, text-output, >=128k context, released since CUTOFF, with an Artificial
//   Analysis intelligence_index in the catalog, priced > 0, and with at least one tool-capable
//   endpoint at >=95% 1-day uptime. Floor price = cheapest such endpoint (3:1 in:out blend).
//   plan band = floor blend <= PLAN_BLEND_CAP; top 10 by intelligence_index; free must include
//   FREE_DEFAULT. Default = cheapest floor blend of the ten, except the free plan (FREE_DEFAULT).
// Usage: node infra/scripts/build-openrouter-plan-catalog.mjs [--write]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CUTOFF = Date.parse("2026-03-01") / 1000;
const PLAN_BLEND_CAP = { free: 0.3, growth: 1.5, business: 4, enterprise: Infinity };
const FREE_DEFAULT = "z-ai/glm-5.3-flash";
// Added to the free plan by the owner (2026-12-29), on top of the ten picked by score.
const FREE_ADDED = ["deepseek/deepseek-v4.1-flash-1214"];
const BEST_FOR = {
  "anthropic/claude-haiku-5.5": "Fast, reliable tool calling at very low cost",
  "meta/muse-ember": "Low-cost general chat and light agents",
  "deepseek/deepseek-v4.1-flash-1017": "Cheap long-context coding and agent loops",
  "deepseek/deepseek-v4.1-flash-1214": "Cheapest agent loops for planner and workers",
  "thinkingmachines/inkling-2-small": "Budget summarising and routing",
  "inclusionai/ling-3.1-flash": "High-volume simple tasks",
  "minimax/minimax-m3.1-flash": "Budget agents and drafting",
  "qwen/qwen3.8-flash": "Fast multilingual tasks",
  "openai/gpt-6-luna": "Cheap OpenAI-style tool calling",
  "z-ai/glm-5.3-flash": "Cheapest efficient coding and long-horizon agent tasks (multimodal)",
  "xiaomi/mimo-v2.6-flash": "Budget batch work",
  "google/gemini-4-hydrogen": "Strong all-round agent at a mid price",
  "openai/gpt-6.1-terra": "Balanced reasoning and tool use",
  "tencent/hy4": "Value general assistant work",
  "z-ai/glm-5.3": "Agentic coding at low cost",
  "google/gemini-3.8-flash": "Fast multimodal assistant",
  "xiaomi/mimo-v2.6-pro": "Budget reasoning",
  "google/gemini-4-neon": "Top-tier reasoning for complex agents",
  "google/gemini-4-carbon": "Strong reasoning with long context",
  "openai/gpt-6.2-sol": "Complex multi-step tool use",
  "anthropic/claude-sonnet-5.5": "Dependable multi-step business tasks and code",
  "openai/gpt-6.1-sol": "Complex multi-step tool use",
  "google/gemini-4-argon": "Reasoning-heavy workflows",
  "moonshotai/kimi-k3.1-pro": "Long-horizon agentic coding",
  "openai/gpt-6-sol": "General agent work",
  "anthropic/claude-fable-5.2": "Hardest agentic and reasoning tasks",
  "openai/gpt-6.2-astra": "Hardest agentic and reasoning tasks",
  "anthropic/claude-opus-5.5": "Deep reasoning and careful long-running agents",
  "openai/gpt-6-astra": "Frontier reasoning",
};

const get = async (url) => (await fetch(url)).json();
const catalog = (await get("https://openrouter.ai/api/v1/models")).data;
const cands = catalog.filter((m) => !m.id.includes(":") && !m.id.startsWith("~")
  && (m.supported_parameters || []).includes("tools")
  && JSON.stringify(m.architecture.output_modalities) === '["text"]'
  && m.created >= CUTOFF && m.context_length >= 128000 && !m.expiration_date
  && Number(m.pricing.prompt) > 0 && (m.benchmarks?.artificial_analysis?.intelligence_index ?? 0) >= 10);
const rows = [];
for (const m of cands) {
  const eps = (await get(`https://openrouter.ai/api/v1/models/${m.id}/endpoints`)).data.endpoints
    .filter((e) => (e.supported_parameters || []).includes("tools") && Number(e.pricing.prompt) > 0 && (e.uptime_last_1d ?? 0) >= 95);
  if (!eps.length) continue;
  const best = eps.reduce((a, b) => (3 * Number(a.pricing.prompt) + Number(a.pricing.completion) <= 3 * Number(b.pricing.prompt) + Number(b.pricing.completion) ? a : b));
  const per1m = (v) => Math.round(Number(v) * 1e6 * 1e6) / 1e6;
  const floorIn = per1m(best.pricing.prompt), floorOut = per1m(best.pricing.completion);
  rows.push({
    id: m.id, label: m.name.replace(/^[^:]+:\s*/, ""), bestFor: BEST_FOR[m.id] ?? "General agent work",
    intelligenceIndex: m.benchmarks.artificial_analysis.intelligence_index,
    listInUsdPer1M: per1m(m.pricing.prompt), listOutUsdPer1M: per1m(m.pricing.completion),
    floorInUsdPer1M: floorIn, floorOutUsdPer1M: floorOut, floorProvider: best.provider_name,
    contextLength: m.context_length, blend: (3 * floorIn + floorOut) / 4,
  });
}
const plans = {};
for (const [plan, cap] of Object.entries(PLAN_BLEND_CAP)) {
  const pool = rows.filter((r) => r.blend <= cap).sort((a, b) => b.intelligenceIndex - a.intelligenceIndex);
  let ten = pool.slice(0, 10);
  if (plan === "free" && !ten.some((r) => r.id === FREE_DEFAULT)) ten = [...pool.slice(0, 9), rows.find((r) => r.id === FREE_DEFAULT)];
  if (plan === "free") ten = [...rows.filter((r) => FREE_ADDED.includes(r.id) && !ten.includes(r)), ...ten];
  const cheapest = [...ten].sort((a, b) => a.blend - b.blend)[0];
  plans[plan] = { default: plan === "free" ? FREE_DEFAULT : cheapest.id, models: ten };
}
const clean = ({ blend, ...rest }) => rest;
const snapshot = new Date().toISOString().slice(0, 10);
const out = `// GENERATED by infra/scripts/build-openrouter-plan-catalog.mjs from the public OpenRouter catalog
// on ${snapshot}. Do not edit by hand; rerun the script. Prices are USD per 1M tokens; "floor" is the
// cheapest tool-capable endpoint at build time (what provider.sort="price" routes to), "list" is the
// catalog's headline price. Intelligence index is Artificial Analysis' value as embedded in the
// catalog (general intelligence, NOT a tool-calling score; the catalog's agentic_index is empty).
import type { PlanCatalogEntry } from "./openrouter-plan-catalog.js";

export const PLAN_CATALOG_SNAPSHOT_DATE = ${JSON.stringify(snapshot)};
export const PLAN_CATALOG_DEFAULTS: Record<"free" | "growth" | "business" | "enterprise", string> = ${JSON.stringify(Object.fromEntries(Object.entries(plans).map(([k, v]) => [k, v.default])), null, 2)};
export const PLAN_CATALOG_DATA: Record<"free" | "growth" | "business" | "enterprise", PlanCatalogEntry[]> = ${JSON.stringify(Object.fromEntries(Object.entries(plans).map(([k, v]) => [k, v.models.map(clean)])), null, 2)};
`;
const target = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../packages/billing-core/src/openrouter-plan-catalog.data.ts");
if (process.argv.includes("--write")) { fs.writeFileSync(target, out); console.log("wrote", target); } else console.log(out);
