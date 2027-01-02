import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";

let running = { running: false };
vi.mock("./process-supervisor.mjs", () => ({ appState: () => running, startApp: () => running, stopApp: () => {} }));
const { handleApp } = await import("./app-routes.mjs");
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

describe("passing a page request to a running app", () => {
  it("keeps the path and drops the harness token", async () => {
    let seen;
    const app = createServer((req, res) => { seen = { url: req.url, token: req.headers["x-naelao-container-control"] }; res.writeHead(201, { "content-type": "text/html" }).end("<p>hi</p>"); });
    const harness = createServer(handleApp);
    const port = await listen(harness);
    const ask = () => fetch(`http://127.0.0.1:${port}/app/http/a/b?c=1`, { headers: { "x-naelao-container-control": "secret" } });
    expect((await ask()).status).toBe(503);
    running = { running: true, port: await listen(app) };
    const answer = await ask();
    expect([answer.status, await answer.text()]).toEqual([201, "<p>hi</p>"]);
    expect(seen).toEqual({ url: "/a/b?c=1", token: undefined });
    app.close(); harness.close();
  });
});
