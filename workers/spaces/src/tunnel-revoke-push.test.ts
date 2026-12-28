// D16.M7: revoking a machine tells the agents worker to close its connection.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("tunnel revoke push", () => {
  it("calls the agents revoke route after a revoke or remove", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    const route = source.slice(source.indexOf('app.post("/spaces/:spaceId/tunnels/:machineId/:action"'), source.indexOf('app.post("/spaces/:spaceId/tunnel-authority"'));
    expect(route).toContain('(action === "revoke" || action === "remove")');
    expect(route).toContain("/internal/tunnels/revoke");
  });
});
