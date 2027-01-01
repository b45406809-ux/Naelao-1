import { errorLabel } from "@naelao/http";
/** D12.M5.3: remember when a person last wrote on WhatsApp; the sender checks it (notifications worker).
 *  Best effort: a lost write leaves the provider's own 24-hour rule in charge, so it never blocks ingress. */
export async function noteWhatsAppInbound(db: D1Database, spaceId: string, sender: string): Promise<void> {
  const phone = sender.replace(/\D/g, "");
  if (!phone) return;
  try {
    await db.prepare("INSERT INTO whatsapp_last_inbound(space_id,phone,received_at) VALUES(?,?,?) ON CONFLICT(space_id,phone) DO UPDATE SET received_at=excluded.received_at")
      .bind(spaceId, phone, Math.floor(Date.now() / 1000)).run();
  } catch (error) {
    console.warn("[channels] WhatsApp window not recorded:", errorLabel(error));
  }
}
