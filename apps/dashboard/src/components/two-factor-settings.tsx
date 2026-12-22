"use client";

import { useEffect, useState, type FormEvent } from "react";
import { confirmTwoFactor, disableTwoFactor, getTwoFactorStatus, secondFactor, startTwoFactor, withErrorRef } from "@/lib/api";

const field = "w-full max-w-xs px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 outline-none";
const primary = "px-4 py-2 bg-brand-600 hover:bg-brand-700 disabled:bg-brand-300 text-white font-medium rounded-lg";

/** D01.W7: turn authenticator-app sign-in on or off. Backup codes are shown once. */
export function TwoFactorSettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void getTwoFactorStatus().then((status) => { if (active) setEnabled(status.enabled); })
      .catch((err: unknown) => { if (active) setError(withErrorRef(err, "Could not load two-factor status.")); });
    return () => { active = false; };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await action(); setCode(""); }
    catch (err) { setError(withErrorRef(err, "That did not work.")); }
    finally { setBusy(false); }
  }
  const confirm = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    const result = await confirmTwoFactor(code.replace(/\s/g, ""));
    setBackupCodes(result.backup_codes);
    setSetup(null);
    setEnabled(true);
  }); };
  const disable = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    await disableTwoFactor(secondFactor(code));
    setBackupCodes(null);
    setEnabled(false);
  }); };

  return (
    <div className="space-y-4 text-sm text-gray-700">
      {enabled === null && !error && <p role="status">Loading…</p>}
      {backupCodes && (
        <div>
          <p className="font-medium text-gray-900">Save these backup codes now. They are not shown again.</p>
          <ul aria-label="Backup codes" className="mt-2 grid max-w-xs grid-cols-2 gap-1 font-mono">{backupCodes.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      )}
      {enabled === false && !setup && (
        <>
          <p>Ask for a code from your authenticator app each time you sign in.</p>
          <button type="button" className={primary} disabled={busy} onClick={() => void run(async () => setSetup(await startTwoFactor()))}>Set up</button>
        </>
      )}
      {enabled === false && setup && (
        <form onSubmit={confirm} className="space-y-3">
          <p>Add this key to your authenticator app, or <a className="text-brand-600 underline" href={setup.otpauth_uri}>open it in the app on this device</a>.</p>
          <code className="block break-all rounded bg-gray-100 px-3 py-2">{setup.secret}</code>
          <label htmlFor="two-factor-code" className="block font-medium">Code from the app</label>
          <input id="two-factor-code" className={field} value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" autoComplete="one-time-code" />
          <div><button type="submit" className={primary} disabled={busy}>Turn on</button></div>
        </form>
      )}
      {enabled && (
        <form onSubmit={disable} className="space-y-3">
          <p>Two-factor sign-in is on.</p>
          <label htmlFor="two-factor-off" className="block font-medium">To turn it off, enter a current code or a backup code</label>
          <input id="two-factor-off" className={field} value={code} onChange={(e) => setCode(e.target.value)} required autoComplete="one-time-code" />
          <div><button type="submit" className="px-4 py-2 border border-gray-300 rounded-lg font-medium" disabled={busy}>Turn off</button></div>
        </form>
      )}
      {error && <p role="alert" className="text-red-600">{error}</p>}
    </div>
  );
}
