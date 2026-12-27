// D09.M5.3: a schedule's recipient list stores hashes of normalized addresses, never the addresses.
// "+33 6 12…", "0033612…" and "User@Example.com" each match the one form they normalize to.

export function normalizeContact(address: string): string | null {
  const value = address.trim();
  // "Name <a@b.c>" names the address in the brackets.
  const bracketed = /<([^<>]*)>\s*$/.exec(value)?.[1]?.trim();
  if (bracketed !== undefined || value.includes("@")) {
    const email = (bracketed ?? value).toLowerCase();
    return /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email) && email.length <= 254 ? email : null;
  }
  const compact = value.replace(/[\s().-]/g, "");
  const phone = compact.startsWith("00") ? `+${compact.slice(2)}` : compact;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

export async function scheduledContactHash(address: string): Promise<string | null> {
  const contact = normalizeContact(address);
  if (!contact) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(contact)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
