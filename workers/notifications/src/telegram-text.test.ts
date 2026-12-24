import { describe, expect, it } from "vitest";
import { telegramText } from "./telegram-text.js";

describe("telegramText", () => {
  it("turns bold, code and links into Telegram HTML and escapes the rest", () => {
    expect(telegramText("**Done** <ok> `a**b` [site](https://x.dev/?a=1&b=2)")).toEqual({ parse_mode: "HTML",
      text: '<b>Done</b> &lt;ok&gt; <code>a**b</code> <a href="https://x.dev/?a=1&amp;b=2">site</a>' });
  });
  it("leaves a plain message alone", () => {
    expect(telegramText("2 < 3 & *not* bold")).toEqual({ text: "2 < 3 & *not* bold" });
  });
});
