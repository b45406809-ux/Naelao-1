// D22.W10 / D22.M6.1: ICU-style message catalog for the shell. English is the source of truth; every other locale
// must define every key (enforced by i18n.test.ts). Placeholders are {name}; plurals are
// {name, plural, one {...} other {...}} and use Intl.PluralRules, so Arabic plural categories work too.

export const SOURCE_LOCALE = "en" as const;
export const SUPPORTED_LOCALES = ["en", "ar"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const MESSAGES = {
  en: {
    "chat.empty.start": "Ask {bot} anything",
    "chat.reply.announce": "{bot} replied",
    "chat.attachments.count": "{count, plural, one {# file attached} other {# files attached}}",
    "chat.error.generic": "Something went wrong. Try again.",
    "billing.usage.alert": "You have used {percent}% of your monthly credits.",
    "help.search.placeholder": "Search help",
    "help.search.results": "{count, plural, =0 {No help articles match} one {# help article matches} other {# help articles match}}",
    "onboarding.checklist.title": "Get your first bot working",
    "onboarding.checklist.progress": "{done} of {total} steps done",
    "onboarding.checklist.complete": "All set. Your first bot is ready.",
  },
  ar: {
    "chat.empty.start": "اسأل {bot} أي شيء",
    "chat.reply.announce": "ردّ {bot}",
    "chat.attachments.count": "{count, plural, zero {لا توجد ملفات مرفقة} one {ملف مرفق واحد} two {ملفان مرفقان} few {# ملفات مرفقة} many {# ملفًا مرفقًا} other {# ملف مرفق}}",
    "chat.error.generic": "حدث خطأ ما. حاول مرة أخرى.",
    "billing.usage.alert": "استخدمت {percent}% من أرصدتك الشهرية.",
    "help.search.placeholder": "ابحث في المساعدة",
    "help.search.results": "{count, plural, =0 {لا توجد مقالات مساعدة مطابقة} one {مقالة مساعدة مطابقة واحدة} two {مقالتان مطابقتان} few {# مقالات مساعدة مطابقة} many {# مقالة مساعدة مطابقة} other {# مقالة مساعدة مطابقة}}",
    "onboarding.checklist.title": "اجعل أول بوت لك يعمل",
    "onboarding.checklist.progress": "{done} من {total} خطوات منجزة",
    "onboarding.checklist.complete": "كل شيء جاهز. بوتك الأول جاهز.",
  },
} as const satisfies Record<Locale, Record<string, string>>;

export type MessageKey = keyof (typeof MESSAGES)[typeof SOURCE_LOCALE];

export const RTL_LOCALES: ReadonlySet<string> = new Set(["ar", "he", "fa", "ur"]);

export function isSupportedLocale(value: string): value is Locale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}
