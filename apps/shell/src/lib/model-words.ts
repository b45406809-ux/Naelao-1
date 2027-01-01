// billing-core names effort, speed and what each model is best for in English. Here they are in the page's language.
import type { EffortLevel, SpeedLevel } from "@naelao/billing-core";
import { t as st } from "@/lib/i18n/screens/words";

export const effortLabel = (level: EffortLevel): string => st(`words.effort.${level}`);
export const speedLabel = (level: SpeedLevel): string => st(level === "very_fast" ? "words.speed.veryFast" : `words.speed.${level}`);

const BEST = {
  "Agentic coding at low cost": "words.best.agenticCheap",
  "Balanced reasoning and tool use": "words.best.balanced",
  "Budget agents and drafting": "words.best.budgetAgents",
  "Budget batch work": "words.best.budgetBatch",
  "Budget reasoning": "words.best.budgetReasoning",
  "Budget summarising and routing": "words.best.budgetSummaries",
  "Cheap OpenAI-style tool calling": "words.best.cheapTools",
  "Cheap long-context coding and agent loops": "words.best.cheapLong",
  "Cheapest agent loops for planner and workers": "words.best.cheapestLoops",
  "Cheapest efficient coding and long-horizon agent tasks (multimodal)": "words.best.cheapestCoding",
  "Complex multi-step tool use": "words.best.complexTools",
  "Deep reasoning and careful long-running agents": "words.best.deep",
  "Dependable multi-step business tasks and code": "words.best.dependable",
  "Fast multilingual tasks": "words.best.multilingual",
  "Fast multimodal assistant": "words.best.multimodal",
  "Fast, reliable tool calling at very low cost": "words.best.fastTools",
  "Frontier reasoning": "words.best.frontier",
  "General agent work": "words.best.general",
  "Hardest agentic and reasoning tasks": "words.best.hardest",
  "High-volume simple tasks": "words.best.highVolume",
  "Long-horizon agentic coding": "words.best.longAgentic",
  "Low-cost general chat and light agents": "words.best.lightChat",
  "Reasoning-heavy workflows": "words.best.heavy",
  "Strong all-round agent at a mid price": "words.best.strongMid",
  "Strong reasoning with long context": "words.best.longContext",
  "Top-tier reasoning for complex agents": "words.best.topTier",
  "Value general assistant work": "words.best.value",
} as const;
/** A line the catalogue adds later shows as it was written. */
export const bestFor = (line: string): string => { const key = BEST[line as keyof typeof BEST]; return key ? st(key) : line; };
