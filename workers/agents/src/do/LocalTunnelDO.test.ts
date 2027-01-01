import { describe, expect, it, vi } from "vitest";
import { posix } from "node:path";
import { mintInternalToken } from "@naelao/http";
import { LocalTunnelDO } from "./LocalTunnelDO.js";
import { createNamedTunnelGateway } from "../tunnels/host.js";

async function fixture(machineId = "machine") {
  const data = new Map<string, unknown>(), outbox: string[] = [];
  const identity = { tenantId: "tenant", spaceId: "space", machineId };
  data.set("machine_identity", identity); data.set("socket_generation", 1);
  const makeSocket = () => {
    // Attachments persist across calls, as they do in a hibernating Durable Object socket.
    let attachment: Record<string, unknown> = { ...identity, generation: 1, keyVersion: 1, connectedAt: Date.now(), expiresAt: Date.now() + 300000, heartbeatAt: Date.now() };
    return { send: (message: string) => { outbox.push(message); }, close: vi.fn(),
      deserializeAttachment: () => attachment, serializeAttachment: (value: Record<string, unknown>) => { attachment = structuredClone(value); } };
  };
  const sockets = [makeSocket()];
  let transactionTail: Promise<unknown> = Promise.resolve();
  const storage = { get: async (key: string) => data.get(key), put: async (key: string, value: unknown) => { data.set(key, structuredClone(value)); },
    delete: async (key: string) => data.delete(key), setAlarm: async () => undefined,
    list: async ({ prefix }: { prefix: string }) => new Map([...data].filter(([key]) => key.startsWith(prefix))),
    transaction: async (fn: (tx: unknown) => unknown) => {
      const result = transactionTail.then(() => fn(storage));
      transactionTail = result.catch(() => undefined);
      return result;
    } };
  const machine = { schema: 1, ...identity, name: "machine", ownerId: "owner", status: "active", sequence: 1, keyVersion: 1,
    hardware: { platform: "linux", arch: "x64", cpuCount: 2, memoryBytes: 4096, capabilities: [], models: ["local-model"] },
    grants: [{ id: "grant", actorId: "owner", projectId: "project", expiresAt: Date.now() + 300000, roots: [{ path: "/home/owner/project", access: "readwrite" }], commands: ["task1", "task2"], inference: true }] };
  const ctx = { storage, getWebSockets: () => sockets };
  const env = { PLATFORM_SECRET: "test-secret", SPACES_WORKER: { fetch: async () => Response.json({ machine }) } as never };
  const tunnel = new LocalTunnelDO(ctx as never, env);
  const headers = { "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken("test-secret", "tenant") };
  const invocation = (requestId: string, actorId = "owner") => ({ actorId, projectId: "project", runId: "run", requestId, deadline: Date.now() + 60000 });
  const invoke = (requestId: string, command: string, actorId = "owner") => new Request("https://tunnel/exec", { method: "POST", headers,
    body: JSON.stringify({ op: "exec", params: { command }, invocation: invocation(requestId, actorId) }) });
  return { tunnel, socket: sockets[0]!, sockets, storage, ctx, env, machine, outbox, headers, invocation, invoke,
    newTunnel: () => new LocalTunnelDO(ctx as never, env), makeSocket };
}
describe("LocalTunnelDO correlation and multiplexing", () => {
  it("closes oversized machine frames before JSON parsing", async () => {
    const f = await fixture();
    await f.tunnel.webSocketMessage(f.socket as never, "x".repeat(65_537));
    expect(f.socket.close).toHaveBeenCalledWith(1009, "frame too large");
    expect(f.outbox).toHaveLength(0);
  });

  it("rejects non-TLS remote tunnel upgrades", async () => {
    const f = await fixture();
    const response = await f.tunnel.fetch(new Request("http://agents.example.test/connect", { headers: { Upgrade: "websocket" } }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "tunnel_secure_upgrade_required" });
  });
  it("bounds direct machine-authorization bodies before JSON parsing", async () => {
    const f = await fixture();
    const response = await f.tunnel.fetch(new Request("https://tunnel/authorize", {
      method: "POST", body: "x".repeat(32 * 1024 + 1),
    }));
    expect(response.status).toBe(413);
  });
  it("rejects anonymous inference before contacting the enrolled local machine", async () => {
    const f = await fixture();
    const response = await f.tunnel.fetch(new Request("https://tunnel/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "local-model", messages: [{ role: "user", content: "hi" }] }),
    }));
    expect(response.status).toBe(403); expect(f.outbox).toHaveLength(0);
  });
  it("prevents two authorized requests from crossing when responses arrive in reverse order", async () => {
    const f = await fixture();
    const one = f.tunnel.fetch(f.invoke("request-one", "task1"));
    const two = f.tunnel.fetch(f.invoke("request-two", "task2"));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(2));
    const frames = f.outbox.map(text => JSON.parse(text));
    expect(frames.map(frame => frame.request_id)).toEqual(expect.arrayContaining(["request-one", "request-two"]));
    for (const frame of [...frames].reverse()) await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({
      type: "response", request_id: frame.request_id, generation: frame.generation, ok: true, result: { output: frame.params.command },
    }));
    expect(await (await one).json()).toMatchObject({ result: { output: "task1" } });
    expect(await (await two).json()).toMatchObject({ result: { output: "task2" } });
  });

  it("denies actors without an explicit machine grant before dispatch", async () => {
    const f = await fixture();
    const response = await f.tunnel.fetch(f.invoke("request-denied", "task1", "intruder"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "tunnel_machine_grant_denied" });
    expect(f.outbox).toHaveLength(0);
  });

  it("sends only the matching host-granted folders to the local OS sandbox", async () => {
    const f = await fixture();
    const pending = f.tunnel.fetch(f.invoke("request-scoped-root", "task1"));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    const frame = JSON.parse(f.outbox[0]!);
    expect(frame.execution_roots).toEqual([{ path: "/home/owner/project", access: "readwrite" }]);
    expect(frame.payload_hash).toMatch(/^[a-f0-9]{64}$/);
    await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "response", request_id: frame.request_id, generation: frame.generation, ok: true, result: { exitCode: 0 } }));
    await pending;
  });

  it("authorizes machine artifact reads and create-only writes by the explicit root grant", async () => {
    const f = await fixture();
    const dispatch = async (op: string, path: string, requestId: string, access: "read" | "write") => {
      if (access === "read") f.machine.grants[0]!.roots[0]!.access = "read";
      else f.machine.grants[0]!.roots[0]!.access = "readwrite";
      const promise = f.tunnel.fetch(new Request("https://tunnel/exec", { method: "POST", headers: f.headers,
        body: JSON.stringify({ op, params: { path, encoding: "base64", ...(op === "write_file" ? { content: "AQI=", create_only: true } : {}) }, invocation: f.invocation(requestId) }) }));
      await vi.waitFor(() => expect(f.outbox.some(text => JSON.parse(text).request_id === requestId)).toBe(true));
      const frame = f.outbox.map(text => JSON.parse(text)).find(value => value.request_id === requestId)!;
      expect(frame.op).toBe(op);
      await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "response", request_id: requestId, generation: frame.generation, ok: true,
        result: op === "read_file" ? { encoding: "base64", content: "AQI=", bytes: 2 } : { written: true, bytes: 2 } }));
      return promise;
    };
    expect(await (await dispatch("read_file", "/home/owner/project/in.bin", "file-read", "read")).json()).toMatchObject({ status: "succeeded" });
    expect(await (await dispatch("write_file", "/home/owner/project/out.bin", "file-write", "write")).json()).toMatchObject({ status: "succeeded" });
    const denied = await f.tunnel.fetch(new Request("https://tunnel/exec", { method: "POST", headers: f.headers,
      body: JSON.stringify({ op: "write_file", params: { path: "/home/owner/outside.bin", content: "AQI=", encoding: "base64", create_only: true }, invocation: f.invocation("file-denied") }) }));
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "tunnel_machine_grant_denied" });
  });

  it("marks a disconnect indeterminate and does not replay a request after DO restart", async () => {
    const f = await fixture();
    const pending = f.tunnel.fetch(f.invoke("request-restart", "task1"));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    await f.tunnel.webSocketClose(f.socket as never);
    expect(await (await pending).json()).toMatchObject({ status: "indeterminate", error: expect.stringContaining("outcome unknown") });

    // Rehydrate a fresh DO instance over the same persisted storage and reconnect the named machine.
    const replacementSocket = f.makeSocket();
    f.sockets.splice(0, f.sockets.length, replacementSocket);
    const restarted = f.newTunnel();
    const replay = await restarted.fetch(f.invoke("request-restart", "task1"));
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ status: "indeterminate" });
    expect(f.outbox).toHaveLength(1); // the uncertain command was never executed twice
  });

  it("waits for a machine cancellation acknowledgment and returns the terminal outcome", async () => {
    const f = await fixture();
    const pending = f.tunnel.fetch(f.invoke("request-cancel", "task1"));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    const invocation = f.invocation("request-cancel");
    const cancel = await f.tunnel.fetch(new Request("https://tunnel/cancel", { method: "POST", headers: f.headers, body: JSON.stringify({ invocation }) }));
    expect(await cancel.json()).toMatchObject({ result: { status: "indeterminate" } });
    expect(JSON.parse(f.outbox[1]!).type).toBe("cancel");
    const request = JSON.parse(f.outbox[0]!);
    await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "response", request_id: request.request_id,
      generation: request.generation, cancelled: true, ok: false }));
    expect(await (await pending).json()).toMatchObject({ status: "cancelled", request_id: "request-cancel" });
  });

  it("enforces the eight-request limit atomically under concurrent dispatch", async () => {
    const f = await fixture();
    const pending = Array.from({ length: 9 }, (_, index) => f.tunnel.fetch(f.invoke(`parallel-${index}`, `task${index % 2 + 1}`)));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(8));
    expect(await f.storage.get("active_requests")).toHaveLength(8);
    const frames = f.outbox.map((text) => JSON.parse(text));
    for (const frame of frames) await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({
      type: "response", request_id: frame.request_id, generation: frame.generation, ok: true, result: { ok: true },
    }));
    const responses = await Promise.all(pending);
    expect(responses.filter((response) => response.status === 200)).toHaveLength(8);
    expect(responses.filter((response) => response.status === 429)).toHaveLength(1);
    expect(await f.storage.get("active_requests")).toEqual([]);
  });

  it("does not call the authority service per output frame and closes sockets immediately on a pushed revoke", async () => {
    const f = await fixture();
    const pending = f.tunnel.fetch(f.invoke("request-frames", "task1"));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    const spaces = vi.spyOn(f.env.SPACES_WORKER as unknown as { fetch: (...args: unknown[]) => Promise<Response> }, "fetch");
    const before = spaces.mock.calls.length;
    for (let sequence = 0; sequence < 100; sequence += 1) {
      await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "output", request_id: "request-frames", generation: 1, sequence, stream: "stdout", chunk: "x" }));
    }
    // Authority lookups are cached for 60 s per named machine: at most two calls per minute.
    expect(spaces.mock.calls.length - before).toBeLessThanOrEqual(2);
    const revoke = await f.tunnel.fetch(new Request("https://tunnel/revoke", { method: "POST", headers: f.headers, body: "{}" }));
    expect(revoke.status).toBe(200);
    expect(f.socket.close).toHaveBeenCalledWith(1008, "machine revoked");
    await pending;
  });

  it("extends the socket expiry on each heartbeat for ten minutes without closing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const f = await fixture();
      for (let step = 0; step < 40; step += 1) {
        vi.advanceTimersByTime(15_000);
        await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "heartbeat", generation: 1 }));
      }
      expect(f.socket.close).not.toHaveBeenCalled();
      expect(f.outbox.at(-1)).toContain("heartbeat_ack");
    } finally { vi.useRealTimers(); }
  });

  it("tells the program the new expiry on each heartbeat and answers its close", async () => {
    const f = await fixture();
    await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "heartbeat", generation: 1 }));
    expect(JSON.parse(f.outbox.at(-1)!)).toEqual({ type: "heartbeat_ack", generation: 1, expiresAt: f.socket.deserializeAttachment()["expiresAt"] });
    await f.tunnel.webSocketClose(f.socket as never);
    expect(f.socket.close).toHaveBeenCalledWith(1000, "closed");
  });

  it("caps the heartbeat-extended socket expiry at 24 hours from connect", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const f = await fixture();
      const connectedAt = Date.now() - (24 * 3600_000 - 60_000);
      const attachment = (f.socket as unknown as { deserializeAttachment: () => Record<string, unknown> }).deserializeAttachment();
      f.socket.serializeAttachment = vi.fn((value: Record<string, unknown>) => { Object.assign(attachment, value); }) as never;
      Object.assign(attachment, { connectedAt });
      await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "heartbeat", generation: 1 }));
      const written = (f.socket.serializeAttachment as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as { expiresAt: number };
      expect(written.expiresAt).toBe(connectedAt + 24 * 3600_000);
    } finally { vi.useRealTimers(); }
  });

  it("fuzzes 10k file paths against a granted root with zero escapes", async () => {
    const f = await fixture();
    const tunnel = f.tunnel as unknown as { allowed: (machine: unknown, invocation: unknown, op: string, params: Record<string, unknown>) => unknown };
    const root = "/home/owner/project";
    const tokens = ["home", "owner", "project", "project-evil", "Project", "..", ".", "...", ".. ", " ..", "%2e%2e", "%2E%2E", "..%2f",
      "\uFF0E\uFF0E", "\uFF0E", "C:", "C:..", "\\\\?\\", "//", "\\", "", "x", "a b", "\u0000", "~"];
    let seed = 20260101;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    // Independent oracle: Windows-style resolution (backslashes, NFKC, percent-decoding, trailing dots/spaces trimmed).
    const resolves = (candidate: string): string[] | undefined => {
      const parts: string[] = [];
      for (const raw of candidate.replaceAll("\\", "/").normalize("NFKC").split("/")) {
        let segment = raw; try { segment = decodeURIComponent(raw); } catch { return undefined; }
        const trimmed = segment.replace(/[. ]+$/, "");
        if (segment.includes("/") || segment.includes("\\")) return undefined;
        if (trimmed === "" && segment.length > 0) return undefined;
        if (trimmed === "..") { parts.pop(); continue; }
        if (trimmed === "." || trimmed === "") continue;
        parts.push(trimmed);
      }
      return parts;
    };
    const rootParts = resolves(root)!;
    const invocation = { actorId: "owner", projectId: "project", runId: "run", requestId: "fuzz", deadline: Date.now() + 60000 };
    const machine = { ...f.machine, status: "active", sequence: 1, keyVersion: 1 };
    let escapes = 0, allowedCount = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const depth = 1 + random(5);
      const segments = Array.from({ length: depth }, () => tokens[random(tokens.length)]!);
      const path = (random(2) ? root + "/" : "/") + segments.join("/");
      const op = random(2) ? "read_file" : "write_file";
      if (!tunnel.allowed(machine, invocation, op, { path, encoding: "base64" })) continue;
      allowedCount += 1;
      const parts = resolves(path);
      const inside = parts !== undefined && rootParts.every((part, index) => parts[index] === part) && parts.length >= rootParts.length;
      if (!inside) escapes += 1;
    }
    expect(allowedCount).toBeGreaterThan(0);
    expect(escapes).toBe(0);
  });

  it("B20: never allows a path the computer would open outside the granted folder", async () => {
    const f = await fixture();
    const tunnel = f.tunnel as unknown as { allowed: (machine: unknown, invocation: unknown, op: string, params: Record<string, unknown>) => unknown };
    // The computer opens the text it is sent. Comparing a cleaned-up form alone let a look-alike or a backslash
    // name a different folder.
    const tokens = ["home", "owner", "project", "\uFF50roject", "owner\\project", "home\\owner", "pro\u00ADject", "..", "a", "x\\..\\y", "%70roject", ""];
    let seed = 7;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const invocation = { actorId: "owner", projectId: "project", runId: "run", requestId: "fuzz", deadline: Date.now() + 60000 };
    const machine = { ...f.machine, status: "active", sequence: 1, keyVersion: 1 };
    const outside: string[] = [];
    let allowed = 0;
    for (let i = 0; i < 10_000; i += 1) {
      const path = (random(2) ? "/home/owner/project/" : "/") + Array.from({ length: 1 + random(4) }, () => tokens[random(tokens.length)]!).join("/");
      if (!tunnel.allowed(machine, invocation, "read_file", { path })) continue;
      allowed += 1;
      const opened = posix.resolve(path);
      if (opened !== "/home/owner/project" && !opened.startsWith("/home/owner/project/")) outside.push(path);
    }
    expect(allowed).toBeGreaterThan(0);
    expect(outside.slice(0, 5)).toEqual([]);
  });

  it("denies drive-relative, UNC and device-namespace paths and Windows dot-space traversal", async () => {
    const f = await fixture();
    const tunnel = f.tunnel as unknown as { allowed: (machine: unknown, invocation: unknown, op: string, params: Record<string, unknown>) => unknown };
    const invocation = { actorId: "owner", projectId: "project", runId: "run", requestId: "deny", deadline: Date.now() + 60000 };
    const cases = ["C:foo", "C:..\\secret", "\\\\server\\share\\x", "\\\\?\\C:\\x", "//server/share/x",
      "/home/owner/project/.. ", "/home/owner/project/...", "/home/owner/project/\uFF0E\uFF0E/secret", "/home/owner/project/%2e%2e/secret", "/home/owner/project/a\u0000b"];
    for (const path of cases) {
      expect(tunnel.allowed(f.machine, invocation, "read_file", { path }), path).toBeUndefined();
    }
  });

  it("compares drive-letter roots case-insensitively and keeps sibling prefixes outside", async () => {
    const f = await fixture();
    const tunnel = f.tunnel as unknown as { allowed: (machine: unknown, invocation: unknown, op: string, params: Record<string, unknown>) => unknown };
    const machine = { ...f.machine, grants: [{ ...f.machine.grants[0]!, roots: [{ path: "C:/Users/owner/project", access: "readwrite" }] }] };
    const invocation = { actorId: "owner", projectId: "project", runId: "run", requestId: "drive", deadline: Date.now() + 60000 };
    expect(tunnel.allowed(machine, invocation, "read_file", { path: "c:/users/OWNER/project/notes.txt" })).toBeDefined();
    expect(tunnel.allowed(machine, invocation, "read_file", { path: "C:\\Users\\owner\\project-evil\\x" })).toBeUndefined();
  });

  it("accepts a 30 minute deadline only for job mode and returns 202 without waiting", async () => {
    const f = await fixture();
    const jobBody = (requestId: string, deadline: number, mode?: string) => new Request("https://tunnel/exec", { method: "POST", headers: f.headers,
      body: JSON.stringify({ op: "exec", params: { command: "task1" }, invocation: { ...f.invocation(requestId), deadline, ...(mode ? { mode } : {}) } }) });
    const tooLong = await f.tunnel.fetch(jobBody("sync-long", Date.now() + 25 * 60_000));
    expect(tooLong.status).toBe(403);
    const pending = f.tunnel.fetch(jobBody("job-long", Date.now() + 30 * 60_000, "job"));
    const started = await Promise.race([pending, new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), 2000))]);
    expect(started).not.toBe("timeout");
    expect((started as Response).status).toBe(202);
    expect(await (started as Response).json()).toMatchObject({ request_id: "job-long" });
  });

  it("spills job output beyond 32 KB to R2 and keeps inline output bounded", async () => {
    const put = vi.fn(async () => undefined);
    const f = await fixture();
    (f.env as unknown as { TUNNEL_OUTPUT?: unknown }).TUNNEL_OUTPUT = { put };
    const pending = f.tunnel.fetch(new Request("https://tunnel/exec", { method: "POST", headers: f.headers,
      body: JSON.stringify({ op: "exec", params: { command: "task1" }, invocation: { ...f.invocation("job-output"), deadline: Date.now() + 25 * 60_000, mode: "job" } }) }));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    const chunk = "a".repeat(16_384);
    for (let sequence = 0; sequence < 4; sequence += 1) {
      await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "output", request_id: "job-output", generation: 1, sequence, stream: "stdout", chunk }));
    }
    expect(put).toHaveBeenCalled();
    const record = await f.storage.get("tunnel-request:job-output") as { stdout: string; outputKeys?: string[] };
    expect(new TextEncoder().encode(record.stdout).byteLength).toBeLessThanOrEqual(32_768);
    expect(record.outputKeys!.length).toBeGreaterThan(0);
    expect((await pending).status).toBe(202);
    await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "response", request_id: "job-output", generation: 1, ok: true, result: { exitCode: 0 } }));
    const status = await f.tunnel.fetch(new Request("https://tunnel/request/status", { method: "POST", headers: f.headers, body: JSON.stringify({ invocation: f.invocation("job-output") }) }));
    expect(await status.json()).toMatchObject({ result: { status: "succeeded", outputKeys: expect.any(Array) }, output: { page: 0, pages: 2 } });
    expect(put.mock.calls.every((call) => String((call as unknown[])[0]).startsWith("spaces/"))).toBe(true);
  });

  it("reads a long job's whole output back in order, a page at a time", async () => {
    const stored = new Map<string, string>();
    const f = await fixture();
    (f.env as unknown as { SCRIPTS_R2?: unknown }).SCRIPTS_R2 = { put: async (key: string, value: string) => { stored.set(key, value); },
      get: async (key: string) => stored.has(key) ? { text: async () => stored.get(key)! } : null };
    const pending = f.tunnel.fetch(new Request("https://tunnel/exec", { method: "POST", headers: f.headers,
      body: JSON.stringify({ op: "exec", params: { command: "task1" }, invocation: { ...f.invocation("job-pages"), deadline: Date.now() + 25 * 60_000, mode: "job" } }) }));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    // Big chunks fill the kept part; a small one that would still fit there must not jump ahead of the spilled ones.
    const chunks = ["a".repeat(16_384), "b".repeat(16_000), "c".repeat(16_000), "d", "e".repeat(8_000), "f".repeat(8_000), "g"];
    for (const [sequence, chunk] of chunks.entries())
      await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "output", request_id: "job-pages", generation: 1, sequence, stream: "stdout", chunk }));
    await pending;
    await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "response", request_id: "job-pages", generation: 1, ok: true, result: { exitCode: 0 } }));
    const read = async (page: number) => (await (await f.tunnel.fetch(new Request("https://tunnel/request/status", { method: "POST", headers: f.headers,
      body: JSON.stringify({ page, invocation: f.invocation("job-pages") }) }))).json()) as { output: { pages: number; stdout: string } };
    const first = await read(0);
    let all = first.output.stdout;
    for (let page = 1; page < first.output.pages; page += 1) all += (await read(page)).output.stdout;
    expect(all).toBe(chunks.join(""));
  });

  it("shows the screen only with a screen grant, takes input only with control, and keeps no picture (D16.M12)", async () => {
    const f = await fixture();
    const send = (requestId: string, op: string, params: Record<string, unknown>) => f.tunnel.fetch(new Request("https://tunnel/exec", { method: "POST", headers: f.headers,
      body: JSON.stringify({ op, params, invocation: f.invocation(requestId) }) }));
    expect(await (await send("no-grant", "screen_capture", {})).json()).toMatchObject({ error: "tunnel_machine_grant_denied" });
    f.machine.grants = f.machine.grants.map((grant) => ({ ...grant, screen: "view" as const }));
    expect(await (await send("view-input", "screen_input", { type: "click", x: 1, y: 1 })).json()).toMatchObject({ error: "tunnel_machine_grant_denied" });
    const pending = send("picture", "screen_capture", {});
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    for (const [sequence, chunk] of ["AAAA", "BBBB"].entries())
      await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "output", request_id: "picture", generation: 1, sequence, stream: "stdout", chunk }));
    await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "response", request_id: "picture", generation: 1, ok: true, result: { width: 800, height: 600 } }));
    expect(await (await pending).json()).toMatchObject({ status: "succeeded", result: { width: 800, image: "AAAABBBB" } });
    expect(await f.storage.get("tunnel-request:picture")).toBeUndefined();
  });

  it("releases timed-out durable active slots after marking the result indeterminate", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const f = await fixture();
    const pending = f.tunnel.fetch(f.invoke("request-deadline", "task1"));
    await vi.waitFor(() => expect(f.outbox).toHaveLength(1));
    for (let step = 0; step < 4; step += 1) {
      vi.advanceTimersByTime(15_000);
      await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "heartbeat", generation: 1 }));
    }
    await f.tunnel.alarm();
    expect(await f.storage.get("active_requests")).toEqual([]);
    expect((await f.storage.get("tunnel-request:request-deadline") as { status: string }).status).toBe("indeterminate");
    await pending;
    expect(f.outbox.map(text => JSON.parse(text).type)).toContain("cancel");
    vi.useRealTimers();
  });

  describe("a command sent to a machine id (B18)", () => {
    const machineId = "e808ba38-8f0a-4c8e-99c9-9f7c5cbbf3f0";
    /** The real gateway and hub, with a stand-in registry that refuses a removed member as SpaceDO does. */
    async function wired() {
      const f = await fixture(machineId), registry = { member: true, spaceActive: true }, lookups: string[] = [];
      f.env.SPACES_WORKER = { fetch: async (request: Request) => {
        const body = await request.json() as { action: string; actorId?: string };
        lookups.push(body.action);
        if (!registry.spaceActive || body.actorId && !registry.member) return Response.json({ error_code: "refused" }, { status: 403 });
        return Response.json({ machine: structuredClone(f.machine) });
      } } as never;
      const gateway = createNamedTunnelGateway({ PLATFORM_SECRET: "test-secret", SPACES_WORKER: f.env.SPACES_WORKER as never,
        LOCAL_TUNNEL: { idFromName: (name: string) => name, get: () => ({ fetch: (request: Request) => f.tunnel.fetch(request) }) } as never },
      { tenantId: "tenant", spaceId: "space", actorId: "owner", projectId: "project", runId: () => "run", authorize: async () => true });
      const exec = () => gateway.exec({ machine: machineId, op: "exec", params: { command: "task1" } });
      /** One command that completes, which also fills the hub's 60 s cache from the response frame. */
      const succeed = async () => {
        const sent = f.outbox.length, pending = exec();
        await vi.waitFor(() => expect(f.outbox).toHaveLength(sent + 1));
        const frame = JSON.parse(f.outbox[sent]!);
        await f.tunnel.webSocketMessage(f.socket as never, JSON.stringify({ type: "response", request_id: frame.request_id, generation: 1, ok: true, result: {} }));
        return pending;
      };
      return { ...f, registry, lookups, gateway, exec, succeed };
    }

    it("asks the registry once before sending", async () => {
      const f = await wired();
      expect(await f.succeed()).toMatchObject({ ok: true, status: "succeeded", machine_id: machineId });
      f.lookups.length = 0;
      await f.succeed();
      expect(f.lookups).toEqual(["lookup"]);
    });

    it.each([
      ["the machine is revoked", (f: Awaited<ReturnType<typeof wired>>) => { f.machine.status = "revoked"; }, "tunnel_named_machine_unavailable"],
      ["the person leaves the space", (f: Awaited<ReturnType<typeof wired>>) => { f.registry.member = false; }, "tunnel_machine_revoked_or_unauthorized"],
      ["the space or tenant is suspended", (f: Awaited<ReturnType<typeof wired>>) => { f.registry.spaceActive = false; }, "tunnel_machine_revoked_or_unauthorized"],
      ["the grant is removed", (f: Awaited<ReturnType<typeof wired>>) => { f.machine.grants = []; }, "tunnel_machine_grant_denied"],
    ])("sends nothing on the very next command after %s, without any push", async (_name, revoke, error) => {
      const f = await wired();
      await f.succeed();
      revoke(f);
      expect(await f.exec()).toMatchObject({ ok: false, error });
      expect(f.outbox).toHaveLength(1);
    });

    it("closes the connection on a pushed revoke and sends nothing afterwards", async () => {
      const f = await wired();
      await f.succeed();
      f.machine.status = "revoked";
      await f.tunnel.fetch(new Request("https://tunnel/revoke", { method: "POST", headers: f.headers, body: "{}" }));
      expect(f.socket.close).toHaveBeenCalledWith(1008, "machine revoked");
      expect(await f.exec()).toMatchObject({ ok: false });
      expect(f.outbox).toHaveLength(1);
    });

    it("still checks membership before answering status or cancel", async () => {
      const f = await wired();
      const done = await f.succeed();
      f.registry.member = false;
      await expect(f.gateway.requestStatus(machineId, done.request_id, "run")).rejects.toThrow("tunnel_named_machine_unavailable");
      await expect(f.gateway.cancel(machineId, done.request_id)).rejects.toThrow("tunnel_named_machine_unavailable");
    });
  });
});
