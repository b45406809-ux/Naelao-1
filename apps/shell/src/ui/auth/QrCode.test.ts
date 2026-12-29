import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { encodeQr as original } from "../../../../../packages/ui/src/qr";
import { QrCode } from "./QrCode";
import { encodeQr } from "./qr";

const draw = (value: string, label = "Scan me") => renderToStaticMarkup(React.createElement(QrCode, { value, label }));

describe("QrCode", () => {
  it("draws the same squares as the encoder that is proven against a real decoder", () => {
    for (const text of ["a", "https://t.me/naelao_bot?start=abc123", "x".repeat(120), "é".repeat(90), "x".repeat(213)]) expect(encodeQr(text)).toEqual(original(text));
  });
  it("escapes the label", () => {
    const markup = draw("https://example.test/", '<img src=x onerror="alert(1)">');
    expect(markup).toContain('<path d="M');
    expect(markup).not.toContain("<img");
  });
  it("draws nothing when the text is too long", () => expect(draw("x".repeat(214))).toBe(""));
});
