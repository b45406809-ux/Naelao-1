#!/usr/bin/env node
// Regenerates packages/billing-core/src/openrouter-plan-catalog.data.ts: current prices from the PUBLIC OpenRouter
// catalog (no key needed) for the models listed below. The lists are the owner's choice (approved 2027-01-01), so
// this script never picks models; to change a list, edit it here and in openrouter-plan-catalog.ts (worker pools).
// Only hosts that keep nothing are used (zero data retention), so "floor" is the cheapest such tool-capable host.
// Usage: node infra/scripts/build-openrouter-plan-catalog.mjs [--write]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BEST_FOR = {
  "meta/muse-ember-1.1": "Low-cost general chat and light agents",
  "qwen/qwen4-35b-a3b": "High-volume simple tasks",
  "mistralai/mistral-5-nano": "Budget batch work",
  "mistralai/mistral-5-flash": "General agent work",
  "moonshotai/kimi-k3.2-flash": "Long-horizon agentic coding",
  "anthropic/claude-haiku-5.5": "Fast, reliable tool calling at very low cost",
  "meta/muse-ember": "Low-cost general chat and light agents",
  "deepseek/deepseek-v4.1-flash-1017": "Cheap long-context coding and agent loops",
  "deepseek/deepseek-v4.1-flash-1214": "Cheapest agent loops for planner and workers",
  "thinkingmachines/inkling-2-small": "Budget summarising and routing",
  "minimax/minimax-m3.1-flash": "Budget agents and drafting",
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
  "openai/gpt-6.2-astra": "Hardest agentic and reasoning tasks",
  "anthropic/claude-opus-5.5": "Deep reasoning and careful long-running agents",
  "openai/gpt-6-astra": "Frontier reasoning",
};
const LISTS = {
  "free": [
    "deepseek/deepseek-v4.1-flash-1214",
    "anthropic/claude-haiku-5.5",
    "meta/muse-ember",
    "deepseek/deepseek-v4.1-flash-1017",
    "thinkingmachines/inkling-2-small",
    "minimax/minimax-m3.1-flash",
    "openai/gpt-6-luna",
    "z-ai/glm-5.3-flash",
    "xiaomi/mimo-v2.6-flash",
    "meta/muse-ember-1.1",
    "qwen/qwen4-35b-a3b"
  ],
  "growth": [
    "google/gemini-4-hydrogen",
    "openai/gpt-6.1-terra",
    "anthropic/claude-haiku-5.5",
    "meta/muse-ember",
    "tencent/hy4",
    "deepseek/deepseek-v4.1-flash-1017",
    "z-ai/glm-5.3",
    "thinkingmachines/inkling-2-small",
    "google/gemini-3.8-flash",
    "xiaomi/mimo-v2.6-pro"
  ],
  "business": [
    "google/gemini-4-neon",
    "google/gemini-4-carbon",
    "openai/gpt-6.2-sol",
    "openai/gpt-6.1-sol",
    "anthropic/claude-sonnet-5.5",
    "google/gemini-4-hydrogen",
    "openai/gpt-6.1-terra",
    "google/gemini-4-argon",
    "moonshotai/kimi-k3.1-pro",
    "openai/gpt-6-sol"
  ],
  "enterprise": [
    "openai/gpt-6.2-astra",
    "google/gemini-4-neon",
    "google/gemini-4-carbon",
    "anthropic/claude-opus-5.5",
    "openai/gpt-6.2-sol",
    "openai/gpt-6-astra",
    "openai/gpt-6.1-sol",
    "anthropic/claude-sonnet-5.5",
    "google/gemini-4-hydrogen"
  ]
};
// Worker-only models: in a plan's worker pool but in no plan list.
const WORKER_ONLY = ["mistralai/mistral-5-nano", "moonshotai/kimi-k3.2-flash", "mistralai/mistral-5-flash"];
const DEFAULTS = {
  "free": "z-ai/glm-5.3-flash",
  "growth": "deepseek/deepseek-v4.1-flash-1017",
  "business": "openai/gpt-6.1-terra",
  "enterprise": "google/gemini-4-hydrogen"
};

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../packages/billing-core/src/openrouter-plan-catalog.data.ts");
// Some catalog entries lose their score over time; keep the one already recorded.
const previous = Object.fromEntries([...fs.readFileSync(target, "utf8").matchAll(/"id": "([^"]+)",[^}]*?"intelligenceIndex": ([\d.]+)/g)].map((m) => [m[1], Number(m[2])]));

const get = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()).data;
};
const catalog = new Map((await get("https://openrouter.ai/api/v1/models")).map((m) => [m.id, m]));
const privateHosts = await get("https://openrouter.ai/api/v1/endpoints/zdr");
const per1m = (v) => Math.round(Number(v) * 1e6 * 1e6) / 1e6;
const blend = (e) => 3 * Number(e.pricing.prompt) + Number(e.pricing.completion);

function row(id) {
  const m = catalog.get(id);
  if (!m) throw new Error(`${id} is not in the OpenRouter catalog`);
  const hosts = privateHosts.filter((e) => e.model_id === id && (e.supported_parameters || []).includes("tools") && Number(e.pricing.prompt) > 0);
  if (!hosts.length) throw new Error(`${id} has no tool-capable host that keeps nothing`);
  const best = hosts.reduce((a, b) => (blend(a) <= blend(b) ? a : b));
  return {
    id, label: m.name.replace(/^[^:]+:\s*/, ""), bestFor: BEST_FOR[id] ?? "General agent work",
    intelligenceIndex: m.benchmarks?.artificial_analysis?.intelligence_index ?? previous[id] ?? 0,
    listInUsdPer1M: per1m(m.pricing.prompt), listOutUsdPer1M: per1m(m.pricing.completion),
    floorInUsdPer1M: per1m(best.pricing.prompt), floorOutUsdPer1M: per1m(best.pricing.completion), floorProvider: best.provider_name,
    contextLength: m.context_length,
  };
}

const plans = Object.fromEntries(Object.entries(LISTS).map(([plan, ids]) => [plan, ids.map(row)]));
const workerOnly = WORKER_ONLY.map(row);
const snapshot = new Date().toISOString().slice(0, 10);
const out = `// GENERATED by infra/scripts/build-openrouter-plan-catalog.mjs from the public OpenRouter catalog
// on ${snapshot}. Do not edit by hand; rerun the script. Prices are USD per 1M tokens; "floor" is the
// cheapest tool-capable host that keeps nothing, "list" is the catalog's headline price. Intelligence index is
// Artificial Analysis' value as embedded in the catalog (general intelligence, not a tool-calling score).
import type { PlanCatalogEntry } from "./openrouter-plan-catalog.js";

export const PLAN_CATALOG_SNAPSHOT_DATE = ${JSON.stringify(snapshot)};
export const PLAN_CATALOG_DEFAULTS: Record<"free" | "growth" | "business" | "enterprise", string> = ${JSON.stringify(DEFAULTS, null, 2)};
export const PLAN_CATALOG_DATA: Record<"free" | "growth" | "business" | "enterprise", PlanCatalogEntry[]> = ${JSON.stringify(plans, null, 2)};
export const WORKER_ONLY_CATALOG_DATA: PlanCatalogEntry[] = ${JSON.stringify(workerOnly, null, 2)};
`;
if (process.argv.includes("--write")) { fs.writeFileSync(target, out); console.log("wrote", target); } else console.log(out);
