// D12b.8.5 shared contract for every EmailProvider adapter. Each adapter's test file supplies a harness
// (an adapter wired to a backend the test controls) and calls runEmailProviderContract. This module is
// test-only: it imports vitest and is never imported by the worker runtime.
import { describe, expect, it } from "vitest";
import { EmailProviderError, type EmailProvider } from "./provider.js";

export interface EmailProviderHarness {
  provider: EmailProvider;
  /** An inbox the provider may send from. */
  inboxId: string;
  /** Recipient the backend must refuse (the harness adds it to the backend's suppression list). */
  suppressedAddress: string;
  /** Recipients the backend actually transmitted, in transmission order. */
  transmittedTo(): string[];
  /** Id of an inbox that does not exist for this tenant. */
  unknownInboxId: string;
}

const RECIPIENT = "contract-recipient@example.invalid";

export function runEmailProviderContract(name: string, make: () => Promise<EmailProviderHarness>): void {
  describe(`EmailProvider contract: ${name}`, () => {
    it("sends a message and reads it back by the returned id", async () => {
      const h = await make();
      const sent = await h.provider.sendMessage(h.inboxId, { to: [RECIPIENT], subject: "Contract one", text: "hello" }, "contract-key-1");
      expect(typeof sent.messageId).toBe("string");
      expect(sent.messageId.length).toBeGreaterThan(0);
      const read = await h.provider.getMessage(sent.messageId);
      expect(read).not.toBeNull();
      expect(read).toMatchObject({ id: sent.messageId, inboxId: h.inboxId, subject: "Contract one" });
      expect(read?.to).toContain(RECIPIENT);
      expect(h.transmittedTo()).toEqual([RECIPIENT]);
    });

    it("returns null for a message id the tenant does not own", async () => {
      const h = await make();
      expect(await h.provider.getMessage("contract-missing-message")).toBeNull();
    });

    it("pages listings with a cursor without duplicates or gaps", async () => {
      const h = await make();
      const ids = new Set<string>();
      for (const i of [1, 2, 3]) {
        const r = await h.provider.sendMessage(h.inboxId, { to: [RECIPIENT], subject: `Page ${i}`, text: "p" }, `contract-page-${i}`);
        ids.add(r.messageId);
      }
      const first = await h.provider.listMessages({ inboxId: h.inboxId, limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = await h.provider.listMessages({ inboxId: h.inboxId, limit: 2, cursor: first.nextCursor });
      expect(second.nextCursor).toBeNull();
      const seen = [...first.items, ...second.items].map(m => m.id);
      expect(new Set(seen).size).toBe(3);
      expect(new Set(seen)).toEqual(ids);
    });

    it("searches a listing by subject", async () => {
      const h = await make();
      const wanted = await h.provider.sendMessage(h.inboxId, { to: [RECIPIENT], subject: "Quarterly invoice", text: "a" }, "contract-search-1");
      await h.provider.sendMessage(h.inboxId, { to: [RECIPIENT], subject: "Lunch", text: "b" }, "contract-search-2");
      const found = await h.provider.listMessages({ inboxId: h.inboxId, query: "invoice" });
      expect(found.items.map(m => m.id)).toEqual([wanted.messageId]);
    });

    it("refuses a listing for an inbox the tenant does not own", async () => {
      const h = await make();
      const error = await h.provider.listMessages({ inboxId: h.unknownInboxId }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(EmailProviderError);
      expect((error as EmailProviderError).code).toBe("not_found");
    });

    it("sends once per idempotency key: a retry returns the first result and transmits nothing new", async () => {
      const h = await make();
      const first = await h.provider.sendMessage(h.inboxId, { to: [RECIPIENT], subject: "Once", text: "once" }, "contract-retry-key");
      const retry = await h.provider.sendMessage(h.inboxId, { to: [RECIPIENT], subject: "Once", text: "once" }, "contract-retry-key");
      expect(retry.messageId).toBe(first.messageId);
      expect(h.transmittedTo()).toEqual([RECIPIENT]);
    });

    it("refuses a suppressed recipient before transmitting anything", async () => {
      const h = await make();
      const error = await h.provider.sendMessage(h.inboxId, { to: [h.suppressedAddress], subject: "Blocked", text: "b" }, "contract-suppressed-key")
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(EmailProviderError);
      expect((error as EmailProviderError).code).toBe("recipient_suppressed");
      expect(h.transmittedTo()).not.toContain(h.suppressedAddress);
    });

    it("sends a stored draft exactly once per idempotency key", async () => {
      const h = await make();
      const draft = await h.provider.createDraft(h.inboxId, { to: [RECIPIENT], subject: "From draft", text: "body" });
      const first = await h.provider.sendDraft(draft.draftId, "contract-draft-key");
      const retry = await h.provider.sendDraft(draft.draftId, "contract-draft-key");
      expect(retry.messageId).toBe(first.messageId);
      expect(h.transmittedTo()).toEqual([RECIPIENT]);
      const read = await h.provider.getMessage(first.messageId);
      expect(read?.subject).toBe("From draft");
    });
  });
}
