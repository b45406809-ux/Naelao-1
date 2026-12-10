// Isolated QA fixture; the server also requires staging, the QA flag, and current owner access.
export const STAGING_CONTAINER_SPACE = "afdb4a74-7af9-440f-80b5-a84bcba16752";
export const STAGING_CONTAINER_PROJECT = "5155f53a-3fbd-4e05-96ae-97ab233a5c9a";
export const STAGING_CONTAINER_MARKER = "naelao-container-smoke-v1";
export const STAGING_CONTAINER_COMMAND = "bash -c 'printf %s naelao-container-smoke-v1'";
export function isStagingContainerFixture(environment: string, enabled: string | undefined, spaceId: string, projectId: string): boolean {
  return environment === "staging" && enabled === "true"
    && spaceId === STAGING_CONTAINER_SPACE && projectId === STAGING_CONTAINER_PROJECT;
}
