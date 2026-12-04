import { expect, it } from "vitest";
import { buildCreateBotGroupPayload } from "./bot-group-payload";

it("sends the explicit host-pool opt-in when creating a bot group", async () => {
  expect(buildCreateBotGroupPayload({ hostBotId: "bot-a", title: "Launch crew", poolEnabled: true })).toEqual({
    host_bot_id: "bot-a", title: "Launch crew", group_pool_enabled: true,
  });
});

it("does not enable the host pool unless the caller opted in", async () => {
  expect(buildCreateBotGroupPayload({ hostBotId: "bot-a", poolEnabled: false })).toEqual({ host_bot_id: "bot-a" });
});
