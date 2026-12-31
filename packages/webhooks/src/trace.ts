// D19.8.4: a queue message carries the trace of the request that sent it. This reads the store that
// @naelao/tracing keeps on globalThis, so this package needs no dependency on it.
export function withTraceId<T extends object>(body: T): T {
  const store = (globalThis as unknown as Record<symbol, { getStore(): { traceId: string } | undefined } | undefined>)[
    Symbol.for("naelao.trace-context")
  ];
  const trace = store?.getStore();
  return !trace || "trace_id" in body ? body : { ...body, trace_id: trace.traceId };
}
