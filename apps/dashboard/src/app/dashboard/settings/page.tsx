"use client";

import { createBillingPortal, getBillingDunningNotificationAttempts, getBillingNotificationDeliveries, getBillingSubscription, getMyPreferences, updateMyPreferences, type BillingDunningNotificationAttempt, type BillingNotificationDelivery, withErrorRef } from "@/lib/api";
import { useAuth } from "@/lib/auth-provider";
import Link from "next/link";
import { TwoFactorSettings } from "@/components/two-factor-settings";
import { useEffect, useState } from "react";

// G-BE40: Settings — subscription info, org info. API key management lives on its own page
// (/dashboard/api-keys) — this page used to embed a second, simpler API-key UI pointed at a
// route (/settings/api-keys) that no worker ever implemented; consolidated onto the one real
// UI (scopes + expiry) instead of maintaining two dead call sites.

function SectionCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white rounded-xl border border-gray-200">
      <div className="px-6 py-4 border-b border-gray-200">
        <h2 className="font-semibold text-gray-900">{title}</h2>
      </div>
      <div className="p-6">{children}</div>
    </div>
  );
}

export default function SettingsPage() {
  const { claims } = useAuth();

  const [language, setLanguage] = useState("");
  const [languageLoading, setLanguageLoading] = useState(true);
  const [languageSaving, setLanguageSaving] = useState(false);
  const [languageMessage, setLanguageMessage] = useState<string | null>(null);
  const [billing, setBilling] = useState<{ plan_tier: string; status: string; current_period_end: string | null; cancel_at_period_end?: boolean } | null>(null);
  const [billingLoading, setBillingLoading] = useState(true);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingPortalOpening, setBillingPortalOpening] = useState(false);
  const [dunningAttempts, setDunningAttempts] = useState<BillingDunningNotificationAttempt[]>([]);
  const [dunningAttemptsLoading, setDunningAttemptsLoading] = useState(false);
  const [dunningAttemptsError, setDunningAttemptsError] = useState(false);
  const [notificationDeliveries, setNotificationDeliveries] = useState<BillingNotificationDelivery[]>([]);
  const [notificationDeliveriesLoading, setNotificationDeliveriesLoading] = useState(false);
  const [notificationDeliveriesError, setNotificationDeliveriesError] = useState(false);

  useEffect(() => {
    let active = true;
    void getMyPreferences().then((preferences) => {
      if (active) setLanguage(preferences.preferred_language ?? "");
    }).catch((err: unknown) => {
      if (active) setLanguageMessage(withErrorRef(err, "Could not load language preference."));
    }).finally(() => { if (active) setLanguageLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (claims?.role !== "owner" && claims?.role !== "admin") {
      setDunningAttempts([]);
      setDunningAttemptsLoading(false);
      setDunningAttemptsError(false);
      setNotificationDeliveries([]);
      setNotificationDeliveriesLoading(false);
      setNotificationDeliveriesError(false);
      return;
    }
    let active = true;
    setDunningAttemptsLoading(true);
    setDunningAttemptsError(false);
    setNotificationDeliveriesLoading(true);
    setNotificationDeliveriesError(false);
    void getBillingDunningNotificationAttempts().then((rows) => {
      if (active) setDunningAttempts(rows);
    }).catch(() => {
      if (active) {
        setDunningAttempts([]);
        setDunningAttemptsError(true);
      }
    }).finally(() => {
      if (active) setDunningAttemptsLoading(false);
    });
    void getBillingNotificationDeliveries().then((rows) => {
      if (active) setNotificationDeliveries(rows);
    }).catch(() => {
      if (active) {
        setNotificationDeliveries([]);
        setNotificationDeliveriesError(true);
      }
    }).finally(() => {
      if (active) setNotificationDeliveriesLoading(false);
    });
    return () => { active = false; };
  }, [claims?.role]);

  useEffect(() => {
    let active = true;
    void getBillingSubscription().then((result) => {
      if (active) setBilling(result);
    }).catch((err: unknown) => {
      if (active) setBillingError(withErrorRef(err, "Could not load subscription status."));
    }).finally(() => { if (active) setBillingLoading(false); });
    return () => { active = false; };
  }, []);

  async function openBillingPortal() {
    setBillingPortalOpening(true);
    setBillingError(null);
    try {
      const portal = await createBillingPortal();
      window.location.assign(portal.portal_url);
    } catch (err) {
      setBillingError(withErrorRef(err, "Could not open the billing portal."));
    } finally {
      setBillingPortalOpening(false);
    }
  }

  async function saveLanguagePreference() {
    setLanguageSaving(true);
    setLanguageMessage(null);
    try {
      await updateMyPreferences({ preferred_language: language.trim() || null });
      setLanguageMessage("Language preference saved.");
    } catch (err) {
      setLanguageMessage(withErrorRef(err, "Could not save language preference."));
    } finally { setLanguageSaving(false); }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
        <p className="text-gray-600 mt-1">
          Manage your account preferences and API access
        </p>
      </div>

      {/* Org Info */}
      <SectionCard title="Two-factor sign-in">
        <TwoFactorSettings />
      </SectionCard>
      <SectionCard title="Organization">
        <div className="space-y-3">
          <div>
            <p className="text-sm text-gray-500">Organization ID</p>
            <p className="font-medium text-gray-900 mt-0.5">
              {claims?.tid ?? "—"}
            </p>
          </div>
          <div>
            <p className="text-sm text-gray-500">Account Email</p>
            <p className="font-medium text-gray-900 mt-0.5">
              {claims?.email ?? "—"}
            </p>
          </div>
          <div>
            <p className="text-sm text-gray-500">Role</p>
            <p className="font-medium text-gray-900 capitalize mt-0.5">
              {claims?.role ?? "—"}
            </p>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Subscription">
        {billingLoading ? <p className="text-sm text-gray-500">Loading subscription status…</p> : billing ? <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm text-gray-500">Current plan</p>
              <p className="font-medium text-gray-900 mt-0.5 capitalize">{billing.plan_tier}</p>
            </div>
            <div>
              <p className="text-sm text-gray-500">Provider status</p>
              <p className={`font-medium mt-0.5 capitalize ${billing.status === "past_due" ? "text-amber-700" : "text-gray-900"}`}>
                {billing.status === "past_due" ? "Payment needs attention" : billing.status.replace(/_/g, " ")}
              </p>
            </div>
            {billing.current_period_end && Number.isFinite(Date.parse(billing.current_period_end)) && <div>
              <p className="text-sm text-gray-500">Current period ends</p>
              <p className="font-medium text-gray-900 mt-0.5">{new Date(billing.current_period_end).toLocaleDateString()}</p>
            </div>}
          </div>
          {billing.status === "past_due" && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Your billing provider reported a payment issue. Review your payment options with the provider. Access follows the current subscription status reported by the provider.
          </p>}
          {billing.cancel_at_period_end && <p className="text-sm text-gray-600">Your subscription is set to cancel at the end of the current period.</p>}
          {(claims?.role === "owner" || claims?.role === "admin") && (dunningAttemptsLoading || dunningAttempts.length > 0 || dunningAttemptsError) && <div className="border-t border-gray-200 pt-3">
            <h3 className="text-sm font-semibold text-gray-900">Recent billing notice attempts</h3>
            <p className="text-xs text-gray-500 mt-1">This shows provider request outcomes. Provider acceptance does not confirm inbox delivery.</p>
            {dunningAttemptsLoading ? <p className="text-sm text-gray-500 mt-2">Loading recent attempts…</p> : <ul className="mt-2 space-y-2">
              {dunningAttemptsError && <li className="text-sm text-gray-600"><span role="status">Attempt status is unavailable right now.</span></li>}
              {dunningAttempts.map((attempt) => <li key={attempt.notification_id} className="rounded-lg border border-gray-200 p-3 text-sm">
                <p className="font-medium text-gray-900">
                  {attempt.accepted_at ? `Provider acceptance recorded ${new Date(attempt.accepted_at).toLocaleString()}` : attempt.provider_outcome === "provider_accepted" ? "Provider accepted request" : attempt.provider_outcome === "provider_rejected" ? `Provider rejected request${attempt.last_http_status ? ` (HTTP ${attempt.last_http_status})` : ""}` : "Provider request outcome is uncertain"}
                </p>
                <p className="text-xs text-gray-500 mt-1">{attempt.attempt_count} recorded attempt{attempt.attempt_count === 1 ? "" : "s"} · last provider attempt {new Date(attempt.last_attempt_at).toLocaleString()}</p>
                {attempt.provider_receipt_id && <p className="text-xs text-gray-500 mt-1">Provider receipt: <code>{attempt.provider_receipt_id}</code></p>}
              </li>)}
            </ul>}
          </div>}
          {(claims?.role === "owner" || claims?.role === "admin") && (notificationDeliveriesLoading || notificationDeliveries.length > 0 || notificationDeliveriesError) && <div className="border-t border-gray-200 pt-3">
            <h3 className="text-sm font-semibold text-gray-900">Recent notification outcomes</h3>
            <p className="text-xs text-gray-500 mt-1">Provider acceptance does not confirm delivery to a recipient. In-app acceptance means the notification was saved. Dead-lettered items exhausted the queue&apos;s configured retries. Ambiguous sends are held without automatic resend.</p>
            {notificationDeliveriesLoading ? <p className="text-sm text-gray-500 mt-2">Loading recent outcomes…</p> : <ul className="mt-2 space-y-2">
              {notificationDeliveriesError && <li className="text-sm text-gray-600"><span role="status">Notification outcome status is unavailable right now.</span></li>}
              {notificationDeliveries.map((item) => <li key={`${item.notification_id}:${item.channel}:${item.provider}`} className="rounded-lg border border-gray-200 p-3 text-sm">
                <p className="font-medium text-gray-900">{item.channel.replace(/_/g, " ")} · {item.outcome === "persisted" ? "saved in app" : item.outcome.replace(/_/g, " ")}{item.last_http_status ? ` (HTTP ${item.last_http_status})` : ""}</p>
                <p className="text-xs text-gray-500 mt-1">{item.provider} · {item.attempt_count} recorded attempt{item.attempt_count === 1 ? "" : "s"} · queue attempt {item.queue_attempts} · last attempted {new Date(item.last_attempt_at).toLocaleString()}</p>
                {item.failure_code && <p className="text-xs text-gray-500 mt-1">Reason: {item.failure_code.replace(/_/g, " ")}</p>}
                {item.provider_receipt_id && <p className="text-xs text-gray-500 mt-1">Provider receipt: <code>{item.provider_receipt_id}</code></p>}
              </li>)}
            </ul>}
          </div>}
          {billing.plan_tier !== "free" && (claims?.role === "owner" || claims?.role === "admin") && <button
            type="button" onClick={() => void openBillingPortal()} disabled={billingPortalOpening}
            className="px-4 py-2 bg-brand-600 hover:bg-brand-700 disabled:bg-brand-300 text-white text-sm font-semibold rounded-lg">
            {billingPortalOpening ? "Opening…" : billing.status === "past_due" ? "Review billing" : "Manage billing"}
          </button>}
        </div> : <p className="text-sm text-gray-500">Subscription status is unavailable.</p>}
        {billingError && <p role="alert" className="text-sm text-red-600 mt-3">{billingError}</p>}
      </SectionCard>

      <SectionCard title="Language preference">
        <p className="text-sm text-gray-500 mb-3">
          Choose a BCP-47 language tag such as en, fr-CA, or sw-KE. Leave blank to follow each message.
        </p>
        <div className="flex items-center gap-3">
          <input
            aria-label="Preferred response language"
            className="border border-gray-300 rounded-md px-3 py-2 text-sm"
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            placeholder="en"
            disabled={languageLoading || languageSaving}
          />
          <button
            type="button"
            onClick={() => void saveLanguagePreference()}
            disabled={languageLoading || languageSaving}
            className="px-4 py-2 bg-brand-600 hover:bg-brand-700 disabled:bg-brand-300 text-white text-sm font-semibold rounded-lg"
          >
            {languageSaving ? "Saving..." : "Save"}
          </button>
        </div>
        {languageMessage && <output className="text-sm text-gray-500 mt-2">{languageMessage}</output>}
      </SectionCard>

      {/* API Keys */}
      <SectionCard title="API Keys">
        <p className="text-sm text-gray-500 mb-4">
          Scoped programmatic access to the Naelao API.
        </p>
        <Link
          href="/dashboard/api-keys"
          className="inline-flex items-center gap-2 px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold rounded-lg transition-colors"
        >
          Manage API Keys
        </Link>
      </SectionCard>
    </div>
  );
}
