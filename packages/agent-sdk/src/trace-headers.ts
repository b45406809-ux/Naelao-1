// D19.8.4: internal fetches made from this package carry the trace of the current request. This
// reads the store that @naelao/tracing keeps on globalThis, so no dependency on it is needed.
export function traceHeaders(): Record<string, string> {
  const trace = (globalThis as unknown as Record<symbol, { getStore(): { traceId: string; sampled?: boolean } | undefined } | undefined>)[
    Symbol.for("naelao.trace-context")
  ]?.getStore();
  if (!trace) return {};
  const span = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return { traceparent: `00-${trace.traceId}-${span}-${trace.sampled === false ? "00" : "01"}`, "x-trace-id": trace.traceId };
}
