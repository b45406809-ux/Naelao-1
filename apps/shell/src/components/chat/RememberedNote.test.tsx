import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { newlyRemembered, RememberedList } from "./RememberedNote";

const fact = (id: string, extra: object = {}) => ({ id, key: "landlord", value: "Sam", category: "shared_fact", confidence: 1, ...extra });

describe("remembered note", () => {
  it("shows only facts the reply added that can be taken back", () => {
    expect(newlyRemembered(new Set(["old"]), [fact("old"), fact("new"), fact("locked", { deletable: false })]).map((f) => f.id)).toEqual(["new"]);
  });

  it("says what was kept, with Undo, and nothing otherwise", () => {
    expect(renderToStaticMarkup(<RememberedList facts={[]} onUndo={() => {}} />)).toBe("");
    const html = renderToStaticMarkup(<RememberedList facts={[fact("a")]} onUndo={() => {}} />);
    expect(html).toContain("Remembered: landlord: Sam");
    expect(html).toContain(">Undo</button>");
  });
});
