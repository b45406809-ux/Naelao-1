import { describe, expect, it } from "vitest";
import { TEMPLATE_STT_MODEL_IDS } from "../../packages/agent-sdk/src/template-stt";
import { STT_ALL_MODEL_IDS } from "../../packages/billing-core/src/openrouter-stt-catalog";

describe("STT model id lists", () => {
  it("the template SDK list (agent-sdk cannot import billing-core) equals the billing catalog", () => {
    expect([...TEMPLATE_STT_MODEL_IDS].sort()).toEqual([...STT_ALL_MODEL_IDS].sort());
  });
});
