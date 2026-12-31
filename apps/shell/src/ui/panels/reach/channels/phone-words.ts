import { t } from "@/lib/i18n/screens/bots";
export interface Policy { allowWebsiteVerification?: boolean; allowSpeechInput?: boolean; allowTelnyxExtensionVoice?: boolean; extensionVoiceProfileId?: string; maxDailyActions: number; maxDailyInboundMessages: number; maxDailyInboundCalls: number; maxCallSeconds: number; greeting: string; voicemail: boolean; transferTo: string | null }
export interface PhoneAction { id: string; kind: string; recipient?: string; sender?: string; status: string; managed_price_version?: string | null; managed_reserved_credits?: number | null; managed_charge_credits?: number | null }
export interface Line { id: string; provider: "twilio" | "telnyx"; phone_number: string | null; installation_id: string | null; handler_sha256: string | null; handler_status: string | null; status: string; policy: Policy | null }
export interface Handler { installation_id: string; name: string; version: string; handler_sha256: string }
interface LineCall { state: string; started_at: number | null; duration_seconds: number | null; caller_hint: string | null; cost_report: { status: string; provider_cost_micros: number | null; currency: string | null } }
export interface PhoneState {
  phone: { provider?: "twilio" | "telnyx"; provider_number_id?: string | null; id: string; phone_number: string | null; status: string; payer: string; capabilities: Record<string, boolean>; policy: Policy; monthly_cost_minor: number | null } | null;
  enabled: boolean;
  managed_available?: boolean; managed_price_version?: string | null;
  managed_rates?: { rental_credits_per_month: number; sms_credits_per_segment: number; call_credits_per_minute: number } | null;
  telnyx_webhook_url?: string | null; telnyx_agentport_shared?: boolean; telnyx_agentport_link_status?: string | null;
  telnyx_extension_voice_limits?: { streaming_enabled: boolean; external_acceptance_recorded: boolean; max_estimated_audio_cost_usd: number | null };
  telnyx_order?: { operation_id: string; status: string; phone_number: string } | null;
  telnyx_release?: { status: string; phone_number: string; next_reconcile_at: string | null } | null;
  extension_lines?: Line[]; phone_handler_candidates?: Handler[];
  recent_telnyx_extension_calls?: LineCall[]; recent_twilio_extension_calls?: LineCall[];
  legacy_numbers?: Array<{ id: string; phone_number: string; provider_number_sid: string }>;
}

export const dollars = (minor: number, currency = "USD"): string => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);
export const hasNumber = (state: PhoneState): boolean => Boolean(state.phone && !["released", "detached"].includes(state.phone.status));
export const ACTION: Record<string, string> = { get draft() { return t("bots.pw.draft"); }, get approved() { return t("bots.pw.approved"); }, get sending() { return t("bots.goingOut"); }, get sent() { return t("bots.pw.sent"); }, get indeterminate() { return t("bots.pw.unsure"); }, get failed() { return t("bots.pw.failed"); }, get cancelled() { return t("bots.pw.cancelled"); } };

/** Why a client line can or can't answer. */
export function lineNote(line: Line, handlers: Handler[]): { ready: boolean; text: string } {
  if (line.status !== "active") return { ready: false, text: t("bots.ln.notWorking") };
  if (line.handler_status !== "active") return { ready: false, text: t("bots.ln.nobody") };
  const known = /^[a-f0-9]{64}$/.test(line.handler_sha256 ?? "") && handlers.some((item) => item.installation_id === line.installation_id && item.handler_sha256 === line.handler_sha256);
  return known ? { ready: true, text: t("bots.ln.ok") } : { ready: false, text: t("bots.ln.changed") };
}

/** What a test call would say and do, in words. */
export function testWords(result: unknown): string {
  const box = result as { response?: { actions?: unknown }; stream_response?: { actions?: unknown } } | null;
  const actions = (box?.response ?? box?.stream_response)?.actions;
  const said = (Array.isArray(actions) ? actions as Array<{ type?: string; text?: string; input?: string }> : []).map((item) => item.type === "hangup" || item.type === "end" ? t("bots.tw.hang") : item.type === "listen" ? item.input === "dtmf" || item.input === "digits" ? t("bots.tw.keys") : t("bots.tw.answer") : item.type === "transfer" ? t("bots.tw.transfer") : item.text ?? "").filter(Boolean);
  return said.join("\n") || t("bots.tw.nothing");
}
export function callLine(call: LineCall): string {
  const cost = call.cost_report;
  return [call.duration_seconds === null ? "" : t("bots.minShort", { count: Math.max(1, Math.round(call.duration_seconds / 60)) }), call.state.replace(/_/g, " "), cost.status === "reported" && cost.provider_cost_micros !== null ? `${(cost.provider_cost_micros / 1_000_000).toFixed(4)} ${cost.currency ?? ""}`.trim() : t("bots.costUnknownYet")].filter(Boolean).join(", ");
}
