// 11.G14: the run a keyed run start belongs to. The same key from the same person in the same conversation names the
// same run, so a resend finds it instead of starting another.
export async function keyedRunId(parts: { tenantId: string; spaceId: string; sessionId: string; userId: string; key: string }): Promise<string> {
  const material = JSON.stringify(["agent-run", parts.tenantId, parts.spaceId, parts.sessionId, parts.userId, parts.key]);
  const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material)))]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
