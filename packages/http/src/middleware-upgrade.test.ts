import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { requestId } from "./middleware.js";

// A WebSocket upgrade is a 101 response carrying the socket. Rebuilding it loses the socket, and the constructor
// refuses the status, so the caller got a 500 and no connected computer could ever come online.
describe("requestId and WebSocket upgrades", () => {
  it("hands the upgrade response back untouched", async () => {
    const upgrade = Object.defineProperties(new Response(null), { status: { value: 101 }, webSocket: { value: {} } });
    const app = new Hono();
    app.use("*", requestId);
    app.get("/connect", () => upgrade);
    const response = await app.request("/connect");
    expect(response).toBe(upgrade);
  });
});
