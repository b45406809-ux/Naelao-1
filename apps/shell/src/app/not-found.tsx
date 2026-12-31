import { cookies, headers } from "next/headers";
import { createTranslator } from "@/lib/i18n/translator";
import "@/lib/i18n/screens/shell";
import type { MessageKey } from "@/lib/i18n/catalog";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";
import { AuthButtonLink, AuthPage } from "@/ui/auth/AuthPage";

// Cloudflare Pages serves dynamic routes only on the Edge runtime, and Next's built-in not-found
// page does not inherit the root layout's runtime, so next-on-pages refused "/_not-found".
export const runtime = "edge";

export default function NotFound() {
  const { t } = createTranslator(resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language")).locale);
  return <AuthPage title={t("shell.shut.missing" as MessageKey)} lead={t("shell.shut.missingBody" as MessageKey)}><AuthButtonLink href="/">{t("shell.goHome" as MessageKey)}</AuthButtonLink></AuthPage>;
}
