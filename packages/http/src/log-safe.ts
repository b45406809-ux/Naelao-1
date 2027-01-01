/**
 * What may be written to a server log about a failure or a request: names, codes and where it happened, never
 * what a person or a model wrote. Error messages often quote their input, so they are not logged.
 */
export function errorLabel(error: unknown): string {
  const record = (error && typeof error === "object" ? error : {}) as { name?: unknown; code?: unknown; status?: unknown; message?: unknown };
  const message = typeof error === "string" ? error : typeof record.message === "string" ? record.message : "";
  const name = typeof record.name === "string" ? record.name : typeof error;
  // Our own errors start with a code such as "made_up_address_blocked:" or "D1_ERROR:".
  const leading = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?=:|$)/.exec(message)?.[1];
  const code = typeof record.code === "string" && /^[\w.-]{1,40}$/.test(record.code) ? record.code : leading;
  const status = typeof record.status === "number" ? String(record.status) : undefined;
  return [name, code, status].filter(Boolean).join(" ");
}

/** A path or key with anything that is not an id or a route word (a file name, an address, a phrase) left out. */
export function safePath(path: string): string {
  return path.split(/[?#]/)[0]!.split("/").map((part) => /^[\w:-]{0,64}$/.test(part) ? part : "*").join("/");
}
