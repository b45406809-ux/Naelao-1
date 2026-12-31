import { cookies, headers } from "next/headers";
import type { MessageKey } from "@/lib/i18n/catalog";
import "@/lib/i18n/screens/shell";
import { createTranslator } from "@/lib/i18n/translator";
import { LOCALE_COOKIE, resolveUserLocale } from "@/lib/user-locale";

export const runtime = "edge";
export function generateMetadata() {
  const { locale } = resolveUserLocale(cookies().get(LOCALE_COOKIE)?.value, headers().get("accept-language"));
  return { title: createTranslator(locale).t("shell.page.status.meta" as MessageKey) };
}

export default function StatusLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
