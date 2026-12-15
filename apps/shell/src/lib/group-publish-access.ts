/** UI visibility hint only; the Spaces API still authenticates the host owner on every request. */
export function canShowGroupFilePublisher(input: {
  group: boolean;
  threadId?: string | undefined;
  groupHostBotId?: string | undefined;
  projectId?: string | undefined;
  projectOwnerId?: string | null | undefined;
  viewerId: string;
}): boolean {
  return input.group && Boolean(input.threadId) && Boolean(input.projectId) &&
    input.groupHostBotId === input.projectId && Boolean(input.viewerId) &&
    input.projectOwnerId === input.viewerId;
}
