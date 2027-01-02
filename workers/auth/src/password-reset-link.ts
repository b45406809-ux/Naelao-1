export function buildBuilderPasswordResetLink(
  dashboardUrl: string | undefined,
  token: string
): string {
  return dashboardUrl
    ? `\n\nOr click this link: ${dashboardUrl.replace(/\/$/, "")}/reset-password#token=${encodeURIComponent(token)}`
    : "";
}
