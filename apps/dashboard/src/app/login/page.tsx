"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-provider";
import { withErrorRef } from "@/lib/api";
import { NaelaoBrandMark } from "@naelao/ui";

export default function LoginPage() {
  const { login, completeLogin, isAuthenticated } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");

  useEffect(() => {
    if (isAuthenticated) router.replace("/dashboard");
  }, [isAuthenticated, router]);

  if (isAuthenticated) return null;

  async function handleSignIn(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (challenge) await completeLogin(challenge, code);
      else {
        const next = await login(email, password);
        if (next) { setChallenge(next.challenge); return; }
      }
      router.replace("/dashboard");
    } catch (err) {
      setError(withErrorRef(err, "Sign in failed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-50 to-brand-100 flex items-center justify-center px-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 mb-4"><NaelaoBrandMark size={64} /></div>
          <h1 className="text-3xl font-bold text-gray-900">Naelao</h1>
          <p className="text-gray-500 mt-1">Naelao team console</p>
        </div>
        <div className="bg-white rounded-2xl shadow-lg overflow-hidden p-8">
          <form onSubmit={handleSignIn} className="space-y-5">
            {challenge ? (
              <div>
                <label htmlFor="login-code" className="block text-sm font-medium text-gray-700 mb-1">Code from your authenticator app</label>
                <input id="login-code" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus autoComplete="one-time-code" placeholder="123456" className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:border-brand-500 outline-none transition" />
                <p className="mt-1.5 text-xs text-gray-500">Lost your phone? Enter one of your backup codes instead.</p>
                <button type="button" onClick={() => { setChallenge(null); setCode(""); setError(null); }} className="mt-2 text-xs text-brand-600 hover:text-brand-700">Back to password</button>
              </div>
            ) : (<>
            <div>
              <label htmlFor="login-email" className="block text-sm font-medium text-gray-700 mb-1">Email address</label>
              <input id="login-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder="you@example.com" className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:border-brand-500 outline-none transition" />
            </div>
            <div>
              <label htmlFor="login-password" className="block text-sm font-medium text-gray-700 mb-1">Password</label>
              <input id="login-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" placeholder="••••••••" className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:border-brand-500 outline-none transition" />
              <div className="mt-1.5 text-right"><a href="/reset-password" className="text-xs text-brand-600 hover:text-brand-700">Forgot password?</a></div>
            </div>
            </>)}
            {error && <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
            <button type="submit" disabled={loading} className="w-full py-2.5 px-4 bg-brand-600 hover:bg-brand-700 disabled:bg-brand-300 text-white font-semibold rounded-lg transition">
              {loading ? "Signing in..." : challenge ? "Verify" : "Sign In"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
