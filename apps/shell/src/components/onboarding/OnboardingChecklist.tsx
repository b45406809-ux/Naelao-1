import * as React from "react";
import { summarizeOnboarding, type OnboardingStep } from "@/lib/onboarding-checklist";
import { createTranslator } from "@/lib/i18n/translator";

// 11.G3: the first-run checklist. Read-only status; each step links to its own surface through the caller.
export function OnboardingChecklist({ steps, locale = "en" }: { steps: readonly OnboardingStep[]; locale?: string }) {
  const { t, dir } = createTranslator(locale);
  const summary = summarizeOnboarding(steps);
  return (
    <section aria-labelledby="onboarding-checklist-title" dir={dir}>
      <h2 id="onboarding-checklist-title">{t("onboarding.checklist.title")}</h2>
      <div role="progressbar" aria-label={t("onboarding.checklist.progress", { done: summary.done, total: summary.total })}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={summary.percent}>
        <span style={{ display: "block", width: `${summary.percent}%`, height: 6, background: "var(--accent, #4f46e5)" }} />
      </div>
      <p>{summary.complete ? t("onboarding.checklist.complete") : t("onboarding.checklist.progress", { done: summary.done, total: summary.total })}</p>
      <ul>
        {steps.map((step) => (
          <li key={step.id} data-done={step.done ? "true" : "false"}>
            <span aria-hidden="true">{step.done ? "✓" : "○"}</span>{" "}
            <span>{step.label}</span>
            {step.optional && <small> (optional)</small>}
            {step.done && <span className="sr-only"> done</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
