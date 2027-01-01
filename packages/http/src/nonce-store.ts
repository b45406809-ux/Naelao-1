import { safePath } from "./log-safe.js";
// D14-07: each internal token nonce is taken once per receiving worker (spec D14.M5.1). The store is one
// Durable Object class, hosted by the analytics worker and bound by every worker that verifies internal tokens
// as INTERNAL_NONCES. A worker without the binding (production, local, tests) does not check.
//
// INTERNAL_TOKEN_REPLAY="log" records a second use and accepts it; "reject" refuses it. A store that cannot be
// reached never refuses a request: the signature and the 60 s window have already been checked, and refusing
// would make this one object a single point of failure for all internal traffic.

/** Longer than a token can stay valid: 60 s either side of the verifier's clock. */
import { traceHeaders } from "./trace-headers.js";
export const NONCE_KEEP_MS = 180_000;

export class NonceStoreDO {
  constructor(private readonly state: DurableObjectState) {
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS seen (key TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  }

  async fetch(request: Request): Promise<Response> {
    const key = await request.text();
    const now = Date.now();
    const fresh = this.state.storage.sql.exec("INSERT OR IGNORE INTO seen (key, at) VALUES (?, ?) RETURNING key", key, now).toArray().length === 1;
    if (await this.state.storage.getAlarm() === null) await this.state.storage.setAlarm(now + NONCE_KEEP_MS);
    return new Response(fresh ? "fresh" : "replayed");
  }

  async alarm(): Promise<void> {
    this.state.storage.sql.exec("DELETE FROM seen WHERE at < ?", Date.now() - NONCE_KEEP_MS);
    if (this.state.storage.sql.exec("SELECT 1 FROM seen LIMIT 1").toArray().length) await this.state.storage.setAlarm(Date.now() + NONCE_KEEP_MS);
  }
}

export interface ReplayEnv {
  INTERNAL_NONCES?: DurableObjectNamespace;
  INTERNAL_TOKEN_REPLAY?: string;
  /** The receiving worker's name, so one token sent to two workers is one use at each. */
  INTERNAL_RECEIVER?: string;
}

/** The running worker's bindings, so the shared verifier needs no change at its call sites. */
async function workerEnv(): Promise<ReplayEnv | undefined> {
  const module = "cloudflare:workers"; // a variable, so that Node-based tests do not try to resolve it
  try {
    return (await import(/* @vite-ignore */ module) as { env?: ReplayEnv }).env;
  } catch {
    return undefined;
  }
}

// The same request object checked twice (middleware, then its handler) is one use.
const taken = new WeakSet<Request>();

/** True when the request may proceed. Call only after the token's signature has been verified. */
export async function takeNonce(request: Request, token: string, env?: ReplayEnv): Promise<boolean> {
  const bindings = env ?? await workerEnv();
  const nonce = /(?:^|,)n=([0-9a-f]{32})(?:,|$)/.exec(token)?.[1];
  if (!bindings?.INTERNAL_NONCES || !nonce || taken.has(request)) return true;
  taken.add(request);
  const receiver = bindings.INTERNAL_RECEIVER ?? "unknown";
  const path = safePath(new URL(request.url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|[^/]{24,}/gi, ":id"));
  let answer: string;
  try {
    const shard = bindings.INTERNAL_NONCES.get(bindings.INTERNAL_NONCES.idFromName(nonce.slice(0, 2)));
    const response = await shard.fetch("https://nonce/take", { method: "POST", headers: traceHeaders(), body: `${receiver}:${nonce}` });
    answer = response.ok ? await response.text() : "unavailable";
  } catch {
    answer = "unavailable";
  }
  if (answer === "fresh") return true;
  const reject = answer === "replayed" && bindings.INTERNAL_TOKEN_REPLAY === "reject";
  console.log(JSON.stringify({ event: answer === "replayed" ? "internal_token_replayed" : "internal_nonce_store_unavailable",
    receiver, method: request.method, path, refused: reject }));
  return !reject;
}
