// The harness's side of showing a running app: start it, say how it is, stop it, and pass page requests to it.
// The owning Durable Object is the only caller (server.mjs has already checked its token).
import { request as httpRequest } from "node:http";
import { appState, startApp, stopApp } from "./process-supervisor.mjs";

const DROPPED = new Set(["host", "connection", "upgrade", "keep-alive", "transfer-encoding", "proxy-authorization", "x-naelao-container-control"]);
const forwarded = headers => Object.fromEntries(Object.entries(headers).filter(([name]) => !DROPPED.has(name)));
const json = (res, status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

export function handleApp(req, res) {
  const path = req.url ?? "";
  if (path.startsWith("/app/http/")) {
    const app = appState();
    if (!app.running) return json(res, 503, { error: "app_not_running" });
    const upstream = httpRequest({ host: "127.0.0.1", port: app.port, method: req.method, path: path.slice("/app/http".length), headers: { ...forwarded(req.headers), host: `localhost:${app.port}` } }, reply => {
      res.writeHead(reply.statusCode ?? 502, forwarded(reply.headers));
      reply.pipe(res);
    });
    upstream.on("error", () => { if (res.headersSent) res.destroy(); else json(res, 502, { error: "app_not_answering" }); });
    return void req.pipe(upstream);
  }
  if (req.method === "GET" && path === "/app/state") return json(res, 200, appState());
  if (req.method === "POST" && path === "/app/stop") { stopApp(); return json(res, 200, { ok: true, ...appState() }); }
  if (req.method !== "POST" || path !== "/app/start") return json(res, 404, { error: "not_found" });
  let body = "";
  req.on("data", chunk => { body += chunk; if (body.length > 10_000) req.destroy(); });
  req.on("end", () => {
    try {
      const { command, port } = JSON.parse(body);
      startApp(command, port);
      // A command that cannot start stops at once: wait a moment so the answer can say so.
      setTimeout(() => {
        const state = appState();
        json(res, 200, state.running ? { ok: true, ...state } : { ok: false, error: `The app stopped as it started (exit code ${state.exit_code}).`, logs: state.log });
      }, 1500);
    } catch (error) { json(res, 400, { ok: false, error: error instanceof Error ? error.message : "app_start_failed" }); }
  });
}
