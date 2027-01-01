// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import VerifyEmailPage from "./page";

const resendVerification = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/api", () => ({ getMe: vi.fn() }));
vi.mock("@/lib/auth-provider", () => ({ useProductAuth: () => ({ isHydrated: true, isAuthenticated: false }), useSessionCredentials: () => null }));
vi.mock("@/lib/product-context", () => ({ useProduct: () => ({ space_id: "s1", slug: "naelao" }) }));
vi.mock("@/lib/productAccount", () => ({ resendVerification, verifyEmail: vi.fn() }));
beforeEach(() => { vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const resend = () => {
  render(<VerifyEmailPage />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: /send/i }));
};

describe("verify email: resend", () => {
  it("does not say a link is coming when the request was refused for asking too often", async () => {
    resendVerification.mockRejectedValue(Object.assign(new Error("Too many requests"), { status: 429 }));
    resend();
    expect(await screen.findByText("You've asked too many times. Wait a minute, then try again.")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("answers the same whether or not the account exists", async () => {
    resendVerification.mockRejectedValue(Object.assign(new Error("nope"), { status: 500 }));
    resend();
    expect(await screen.findByRole("status")).toBeTruthy();
  });
});
