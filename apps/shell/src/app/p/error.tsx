"use client";

import { AuthPage } from "@/ui/auth/AuthPage";
import { Button } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

export default function ProductLoadError({ reset }: { error: Error; reset: () => void }) {
  return <AuthPage title={t("shell.page.loadFailed")} lead={t("shell.page.loadFailedBody")}><Button tone="dark" size="big" onClick={reset}>{t("shell.tryAgain")}</Button></AuthPage>;
}
