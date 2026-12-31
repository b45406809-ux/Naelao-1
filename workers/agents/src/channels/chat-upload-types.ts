/** Programs and installers are refused as chat attachments. The shell keeps the same list (upload-rules.ts). */
export const PROGRAM_EXTENSIONS = ["exe", "msi", "msp", "com", "scr", "pif", "bat", "cmd", "vbs", "vbe", "wsf", "wsh", "jse", "hta", "cpl", "lnk", "reg", "dll", "sys", "jar", "apk", "app", "dmg", "pkg", "deb", "rpm"] as const;

export function isProgramName(name: string): boolean {
  const extension = /\.([a-z0-9]+)$/.exec(name.toLowerCase().replace(/[. ]+$/, ""))?.[1];
  return !!extension && (PROGRAM_EXTENSIONS as readonly string[]).includes(extension);
}

/** A renamed program: Windows (MZ with binary bytes after it), Linux (ELF) or macOS (Mach-O) headers. */
export function isProgramContent(bytes: Uint8Array): boolean {
  const head = Array.from(bytes.subarray(0, 4), byte => byte.toString(16).padStart(2, "0")).join("");
  if (head.startsWith("4d5a")) return bytes.subarray(2, 64).includes(0);
  return ["7f454c46", "feedface", "feedfacf", "cefaedfe", "cffaedfe"].includes(head);
}
