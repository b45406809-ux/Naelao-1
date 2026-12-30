import { describe, expect, it } from "vitest";
import router from "./index.js";

// A browser coming back from a provider must receive the redirect to the app. The router once followed it
// itself and showed the person the API's own answer for that path.
describe("public callbacks pass redirects to the browser", () => {
  const redirects: RequestRedirect[] = [];
  const env = {
    ENVIRONMENT: "staging", JWT_SECRET: "test-jwt-secret-at-least-32-characters", PLATFORM_SECRET: "test-platform-secret-at-least-32-chars",
    AGENTS_WORKER: { fetch: async (request: Request) => { redirects.push(request.redirect); return new Response(null, { status: 302, headers: { location: "https://shell.example/connectors?done=1" } }); } },
  };
  for (const path of ["/v1/connectors/composio%3Agmail/provider-connect/callback?ticket=t", "/v1/connectors/google/oauth/callback?state=s", "/v1/connectors/custom-oauth/orders/oauth/callback?state=s", "/v1/channels/pair-callback/discord?state=s"]) {
    it(path, async () => {
      redirects.length = 0;
      const response = await router.fetch!(new Request(`https://router.example${path}`) as never, env as never, { waitUntil() {}, passThroughOnException() {} } as never);
      expect(redirects).toEqual(["manual"]);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("https://shell.example/connectors?done=1");
    });
  }
});
