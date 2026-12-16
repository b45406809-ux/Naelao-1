"use client";

// 11.G1 / 11.G9: Billing under Space settings. Plans, usage alerts and the model catalogue load in parallel; a failed
// section shows one error and the others still render.

import * as React from "react";
import { useSessionCredentials } from "@/lib/auth-provider";
import { getBillingModelCatalog, getBillingPlans, getBillingUsageAlerts, type BillingPlan, type ModelCatalogResponse, type UsageAlertsResponse } from "@/lib/api";
import { BillingPanel } from "@/components/billing/BillingPanel";
import "@/app/live-settings.css";

export default function BillingSettingsPage() {
  const session = useSessionCredentials();
  const [plans, setPlans] = React.useState<BillingPlan[] | null>(null);
  const [usage, setUsage] = React.useState<UsageAlertsResponse | null>(null);
  const [catalog, setCatalog] = React.useState<ModelCatalogResponse | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const fail = (message: string) => { if (!cancelled) setError((current) => current ?? message); };
    getBillingPlans(session).then((r) => { if (!cancelled) setPlans(r.plans); }, () => fail("Plans are unavailable right now."));
    getBillingUsageAlerts(session).then((r) => { if (!cancelled) setUsage(r); }, () => fail("Usage alerts are unavailable right now."));
    getBillingModelCatalog(session).then((r) => { if (!cancelled) setCatalog(r); }, () => fail("The model catalogue is unavailable right now."));
    return () => { cancelled = true; };
  }, [session]);

  return <BillingPanel plans={plans} usage={usage} catalog={catalog} error={error} />;
}
