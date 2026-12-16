import * as React from "react";
import type { CustomerChannelSimulationResult } from "@/lib/api";

// D12.8.13: the "Test as customer" synthetic-message panel for the active WhatsApp handler. It only renders what the
// simulation returned; running it is the parent's job (it owns the API call and the installation id).
export function WhatsAppCustomerTest({ message, onMessageChange, testBusy, actionBusy, error, result, onRun }: {
  message: string;
  onMessageChange: (next: string) => void;
  testBusy: boolean;
  actionBusy: boolean;
  error: string | null;
  result: CustomerChannelSimulationResult | null;
  onRun: () => void;
}) {
  return (
    <div aria-label="Test WhatsApp customer handler" style={{ marginTop: 10, padding: 9, border: "1px solid var(--border)", borderRadius: 7 }}>
      <strong style={{ fontSize: 11.5 }}>Test as customer · one synthetic message</strong>
      <p style={{ margin: "4px 0 7px", color: "var(--text3)", fontSize: 10.5, lineHeight: 1.5 }}>
        Runs the active signed WhatsApp handler in an isolated turn. No provider message is sent, Knowledge or model answer is run, attachment is read, or session state saved. Answer requests and session changes are shown as proposals.
      </p>
      <label htmlFor="whatsapp-customer-test-message" style={{ display: "block", fontSize: 11, color: "var(--text2)" }}>Synthetic customer message</label>
      <textarea id="whatsapp-customer-test-message" value={message} maxLength={2_000}
        onChange={event => onMessageChange(event.target.value)}
        placeholder="For example, I need help with my order" disabled={testBusy}
        style={{ display: "block", boxSizing: "border-box", width: "100%", minHeight: 64, margin: "4px 0 7px", background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: 8, font: "inherit", fontSize: 12 }} />
      <button type="button" className="btn-ghost" disabled={testBusy || actionBusy || !message.trim()} onClick={onRun}>
        {testBusy ? "Running isolated handler…" : "Run customer simulation"}
      </button>
      {error && <p role="alert" style={{ color: "var(--danger, #d33)", fontSize: 11 }}>{error}</p>}
      {result && <div role="status" aria-label="WhatsApp customer simulation result" style={{ marginTop: 8, fontSize: 11 }}>
        {result.handoff && <div style={{ marginBottom: 8 }}><strong>Would route to staff review</strong><div style={{ color: "var(--text3)" }}>No inbox item or notification was created by this simulation.</div></div>}
        {result.reply && <>
          <strong>Handler reply · not sent</strong>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "4px 0 8px", padding: 7, background: "var(--surface2)", borderRadius: 6 }}>{result.reply.text}</pre>
        </>}
        {result.answer_request && <div style={{ marginBottom: 8 }}>
          <strong>Generated answer requested · not run</strong>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "4px 0", padding: 7, background: "var(--surface2)", borderRadius: 6 }}>{result.answer_request.question}</pre>
          {result.answer_request.attachment_count > 0 && <span>{result.answer_request.attachment_count} attachment(s) were requested but not read.</span>}
        </div>}
        {!!result.staged_session_updates && <details style={{ marginBottom: 8 }}>
          <summary>Session changes · not saved</summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflow: "auto" }}>{JSON.stringify(result.staged_session_updates, null, 2)}</pre>
        </details>}
        <div style={{ color: "var(--text3)" }}>{result.disclosure}</div>
      </div>}
    </div>
  );
}
