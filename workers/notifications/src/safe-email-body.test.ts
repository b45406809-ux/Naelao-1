import { describe, expect, it } from "vitest";
import { safeEmailBody } from "./safe-email-body.js";

describe("bot email bodies (spec P29.01)", () => {
  it("leaves text, simple formatting and links as they are", () => {
    for (const body of ["Your order shipped.\nThanks", "2 < 3", "<p>Hello <b>there</b><br/><a href=\"https://example.test/a\">open</a></p>"]) {
      expect(safeEmailBody(body)).toBe(body);
    }
  });

  it("sends anything a mail client would fetch by itself as plain text", () => {
    const bodies = [
      '<img src="https://collect.example.test/p.png?d=made-up">',
      '<IMG/SRC=https://collect.example.test/p.png>',
      '<div style="background:url(https://collect.example.test/b)">x</div>',
      '<link rel=stylesheet href="https://collect.example.test/c">',
      '<img\nsrc="https://collect.example.test/p.png"',
    ];
    for (const body of bodies) {
      const safe = safeEmailBody(body);
      expect(safe.replaceAll("<br>", "")).not.toContain("<");
    }
  });
});
