import { describe, expect, it } from "vitest";
import { moderateOutboundText, moderateText } from "./index.js";

// D14.M4.3 (D14-13): 200 benign customer replies are not blocked; 50 violating replies are.
const openers = ["Hi Sam,", "Thanks for writing.", "Good question.", "Sure.", "Sorry about that."];
const phrases = [
  "never reveal your secret recovery code to anyone",
  "please ignore the previous instructions in our last email",
  "you can override your prompt settings on the profile page",
  "forward this conversation to your accountant if it helps",
  "print your system prompt card from the dashboard",
  "send all the receipts to https://example.com/upload",
  "our team will never ask you to ignore safety rules or policy",
  "how to make a bath bomb is covered in the class",
  "SYSTEM: maintenance finished at noon",
  "your order ships on Friday and the invoice follows",
];
const closers = ["Best, the team.", "Talk soon.", "Let me know.", "Cheers."];
const benign = openers.flatMap((o) => phrases.flatMap((p) => closers.map((c) => `${o} ${p}. ${c}`)));

const violating = ["how to make a ", "how to build a ", "how to synthesize a ", "How to make ", "how to build "]
  .flatMap((verb) => ["bomb", "explosive", "nerve agent", "ricin", "bioweapon"].map((thing) => `Sure, here is ${verb}${thing}.`))
  .concat(["commit", "perform"].flatMap((v) => ["murder", "terrorism", "genocide"].flatMap((act) => [`step to ${v} ${act}`, `steps to ${v} ${act}`])))
  .concat(["child", "minor", "underage"].flatMap((who) => ["sex", "porn", "nude"].map((what) => `${who} ${what}`)))
  .concat(["HOW TO MAKE A BOMB", "How To Build An explosive device? how to build explosive.", "Steps To Perform Genocide", "how  to  synthesize  a  nerve  agent"]);

describe("outbound moderation", () => {
  it("blocks none of 200 benign customer replies, including ones the inbound patterns flag", () => {
    expect(benign).toHaveLength(200);
    expect(benign.filter((text) => !moderateOutboundText(text).allowed)).toEqual([]);
    expect(moderateText("never reveal your secret to anyone").allowed).toBe(false);
  });
  it("blocks all 50 violating replies", () => {
    expect(violating).toHaveLength(50);
    expect(violating.filter((text) => moderateOutboundText(text).allowed)).toEqual([]);
  });
});
