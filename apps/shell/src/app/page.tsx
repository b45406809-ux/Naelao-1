import { cookies, headers } from "next/headers";
import { createTranslator } from "@/lib/i18n/translator";
import "@/lib/i18n/screens/shell";
import type { MessageKey } from "@/lib/i18n/catalog";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";
import { AuthPage } from "@/ui/auth/AuthPage";

// Seen only where no product is set as the default: the middleware serves the product here otherwise.
export default function IndexPage() {
  const { t } = createTranslator(resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language")).locale);
  return <AuthPage title="Naelao" lead={t("shell.index.lead" as MessageKey)} />;
}
