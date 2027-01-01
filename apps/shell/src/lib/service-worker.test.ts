import { describe, expect, it, vi } from "vitest";
import { registerServiceWorker } from "./service-worker";

describe("service worker registration", () => {
  it("registers /sw.js at the root", async () => {
    const register = vi.fn(async () => "registration");
    expect(await registerServiceWorker({ serviceWorker: { register } } as never)).toBe("registration");
    expect(register).toHaveBeenCalledWith("/sw.js");
  });
  it("does nothing where unsupported or refused", async () => {
    expect(await registerServiceWorker({} as never)).toBeNull();
    expect(await registerServiceWorker({ serviceWorker: { register: async () => { throw new Error("insecure"); } } } as never)).toBeNull();
  });
});
