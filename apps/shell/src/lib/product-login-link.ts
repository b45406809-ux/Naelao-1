/** Extract the WhatsApp bearer from the fragment and return a URL safe to retain in history. */
export function consumeWhatsAppLoginLink(href: string): { token: string | null; cleanHref: string } {
  const url = new URL(href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const token = fragment.get("wa_token") ?? url.searchParams.get("wa_token");
  if (token) {
    url.searchParams.delete("wa_token");
    url.hash = "";
  }
  return { token, cleanHref: url.toString() };
}
