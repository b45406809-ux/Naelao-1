import { describe, expect, it } from "vitest";
import {
  getRunStreamUrlOrNull,
  isTransientRunPollFailureStatus,
} from "./run-poll-recovery";

describe("isTransientRunPollFailureStatus", () => {
  it.each([0, 408, 425, 429, 500, 502, 503])(
    "keeps the durable run recoverable after status %i",
    (status) => {
      expect(isTransientRunPollFailureStatus(status)).toBe(true);
    }
  );

  it.each([400, 401, 403, 404, 409])(
    "does not classify status %i as a transient poll failure",
    (status) => {
      expect(isTransientRunPollFailureStatus(status)).toBe(false);
    }
  );
});

describe("getRunStreamUrlOrNull", () => {
  it("uses a successfully minted stream ticket", async () => {
    const url = "https://example.invalid/stream?ticket=synthetic";
    expect(await getRunStreamUrlOrNull(async () => url)).toBe(url);
  });

  it.each([401, 403, 503])(
    "leaves the watcher on its authorized polling path when ticket minting returns %i",
    async (status) => {
      const ticketError = Object.assign(new Error("Ticket unavailable"), {
        status,
      });
      expect(
        await getRunStreamUrlOrNull(() => Promise.reject(ticketError))
      ).toBeNull();
    }
  );
});
