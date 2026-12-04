export interface CreateBotGroupInput {
  hostBotId: string;
  title?: string;
  poolEnabled?: boolean;
}

export function buildCreateBotGroupPayload(input: CreateBotGroupInput): {
  host_bot_id: string;
  title?: string;
  group_pool_enabled?: true;
} {
  return {
    host_bot_id: input.hostBotId,
    ...(input.title ? { title: input.title } : {}),
    ...(input.poolEnabled === true ? { group_pool_enabled: true as const } : {}),
  };
}
