// The cloud desktop's only door: one picture or one input per request. Only its Durable Object can reach this port.
import { createServer } from "node:http";
import { captureScreen, sendScreenInput } from "./screen.mjs";
import { inputIsSafe } from "./inspect.mjs";

const env = { DISPLAY: process.env.DISPLAY || ":99" };
Object.assign(process.env, env);

// One at a time: two inputs must never interleave on one mouse and keyboard.
let queue = Promise.resolve();
const inTurn = (work) => { const next = queue.then(work, work); queue = next.catch(() => {}); return next; };

const send = (res, status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

createServer((req, res) => {
  // A page open in this desktop's own browser can reach this port. It cannot set Host, so it is refused here.
  if (req.headers.host !== "desktop" || req.headers.origin) return void send(res, 403, { ok: false, error: "forbidden" });
  if (req.method === "GET" && req.url === "/health") return void send(res, 200, { ok: true });
  if (req.method !== "POST" || req.url !== "/screen" && req.url !== "/inspect") return void send(res, 404, { ok: false, error: "not_found" });
  const chunks = [];
  let size = 0;
  req.on("data", (chunk) => { size += chunk.length; if (size > 16_384) req.destroy(); else chunks.push(chunk); });
  req.on("end", async () => {
    try {
      const { input, if_safe: ifSafe } = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      const signal = AbortSignal.timeout(20_000);
      if (req.url === "/inspect") return void send(res, 200, { ok: true, safe: await inTurn(() => inputIsSafe(input)) });
      // Let through without asking: looked at again at the moment of acting, as the page may have changed.
      const result = await inTurn(async () => {
        if (input && ifSafe && !await inputIsSafe(input)) return null;
        return input ? sendScreenInput(input, { signal }) : captureScreen({ signal });
      });
      if (!result) return void send(res, 409, { ok: false, error: "desktop_needs_approval" });
      send(res, 200, { ok: true, result });
    } catch (error) {
      const message = String(error?.message ?? error);
      send(res, 409, { ok: false, error: /^bridge_screen_[a-z_]+/.exec(message)?.[0].replace("bridge_", "desktop_") ?? "desktop_screen_failed" });
    }
  });
}).listen(8080, "0.0.0.0", () => console.log("cloud desktop listening on :8080"));
