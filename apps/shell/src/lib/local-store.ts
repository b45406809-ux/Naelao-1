// localStorage that never throws. When a write is refused (full, or private mode) the value is kept
// for this page's lifetime, so words still waiting to be sent are not lost while the page is open.
const spare = new Map<string, string>();

export function readStored(key: string): string | null {
  const held = spare.get(key);
  if (held !== undefined) return held;
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    spare.delete(key);
  } catch {
    if (value === null) spare.delete(key);
    else spare.set(key, value);
  }
}
