import { labelForCatalogModel } from "@naelao/billing-core";

const MODEL_LABELS: Record<string, string> = {
  "openrouter/z-ai/glm-5.3-flash": "GLM 5.3 Flash",
  "openrouter/deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash",
  "openrouter/deepseek/deepseek-v4.1-flash-1214": "DeepSeek V4.1 Flash 1214",
  "openrouter/anthropic/claude-haiku-5.5": "Claude Haiku 5.5",
  "openrouter/anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5",
  "openrouter/anthropic/claude-opus-5.5": "Claude Opus 5.5",
};

export function modelLabel(model: string): string {
  return MODEL_LABELS[model] ?? labelForCatalogModel(model) ?? (model.startsWith("openrouter/") ? model.slice("openrouter/".length) : model);
}
