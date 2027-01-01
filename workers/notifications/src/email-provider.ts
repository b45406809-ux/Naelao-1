import { errorLabel } from "@naelao/http";
// Transactional email transport selection: Cloudflare Email Service (Workers `send_email` binding)
// first, Resend only as a fallback while RESEND_API_KEY is still configured.

export interface CloudflareEmailAddress { email: string; name?: string }
export interface CloudflareEmailPayload {
  from: string | CloudflareEmailAddress;
  to: string | string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
}
export interface CloudflareEmailBinding { send(message: CloudflareEmailPayload): Promise<{ messageId?: string } | undefined> }

export interface EmailProviderEnv {
  EMAIL?: CloudflareEmailBinding;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_ADDRESS?: string;
}

export type EmailProviderName = "cloudflare_email" | "resend";

export const DEFAULT_EMAIL_FROM = "Naelao <no-reply@naelao.com>";
export const DEFAULT_EMAIL_REPLY_TO = "owner@naelao.com";

export function selectEmailProvider(env: EmailProviderEnv): EmailProviderName | null {
  if (env.EMAIL && typeof env.EMAIL.send === "function") return "cloudflare_email";
  if (env.RESEND_API_KEY) return "resend";
  return null;
}

/** Parses `Name <addr@host>` or a bare address into the Email Service address shape. */
export function parseFromAddress(value: string): string | CloudflareEmailAddress {
  const m = /^\s*"?([^"<>]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(value);
  if (!m) return value.trim();
  const name = m[1]!.trim();
  return name ? { email: m[2]!, name } : m[2]!;
}

export function plainTextFromHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const l = label.replace(/<[^>]+>/g, "").trim();
      return l && l !== href ? `${l} (${href})` : href;
    })
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildCloudflareEmail(env: EmailProviderEnv, input: { to: string; replyTo?: string | undefined; subject: string; html: string; text?: string; headers?: Record<string, string> | undefined }): CloudflareEmailPayload {
  const subject = input.subject.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 998);
  return {
    from: parseFromAddress(env.EMAIL_FROM || DEFAULT_EMAIL_FROM),
    to: input.to,
    replyTo: input.replyTo || env.EMAIL_REPLY_TO || DEFAULT_EMAIL_REPLY_TO,
    subject,
    text: input.text ?? plainTextFromHtml(input.html),
    html: input.html,
    ...(input.headers ? { headers: input.headers } : {}),
  };
}

export type CloudflareSendResult =
  | { ok: true; messageId?: string }
  | { ok: false; status: number; code: string };

const RATE_LIMIT_CODES = new Set(["E_RATE_LIMIT_EXCEEDED", "E_DAILY_LIMIT_EXCEEDED"]);

/** Sends through the binding. A coded Email Service error or malformed argument is a definite
 *  rejection (`ok:false`); an uncoded runtime/network error is ambiguous and is rethrown so the
 *  caller can retry without claiming the message was or was not accepted. Never logs the
 *  message body, recipient or links. */
export async function sendViaCloudflareEmail(binding: CloudflareEmailBinding, payload: CloudflareEmailPayload): Promise<CloudflareSendResult> {
  try {
    const result = await binding.send(payload);
    const id = typeof result?.messageId === "string" && /^[A-Za-z0-9._:<>@=+-]{1,128}$/.test(result.messageId) ? result.messageId : undefined;
    return { ok: true, ...(id ? { messageId: id } : {}) };
  } catch (error) {
    const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : undefined;
    if (code) {
      const status = RATE_LIMIT_CODES.has(code) ? 429 : 422;
      // eslint-disable-next-line no-console -- code only; message may echo recipient addresses
      console.error(`[notifications/email] cloudflare email rejected code=${code}`);
      return { ok: false, status, code };
    }
    if (error instanceof TypeError) {
      console.error(`[notifications/email] cloudflare email invalid message: ${errorLabel(error)}`);
      return { ok: false, status: 400, code: "E_INVALID_MESSAGE" };
    }
    console.error("[notifications/email] cloudflare email send outcome ambiguous (runtime error)");
    throw error;
  }
}
