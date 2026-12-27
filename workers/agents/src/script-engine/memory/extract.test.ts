import { describe, expect, it, vi } from "vitest";
import { extractAndRemember, parseFacts, worthExtracting } from "./extract.js";

describe("automatic fact extraction", () => {
  it("runs only for messages where the person speaks about themselves", () => {
    expect(worthExtracting("My wife's birthday is 3 May")).toBe(true);
    expect(worthExtracting("אני גר בחיפה")).toBe(true);
    expect(worthExtracting("Summarise this page")).toBe(false);
    expect(worthExtracting("The shop closes on Tuesdays.")).toBe(true);
    expect(worthExtracting("When does the shop close?")).toBe(false);
  });

  it("lets the model judge messages in other languages, whatever their script", () => {
    for (const message of ["Mi hijo se llama Leo.", "Duka letu linafungwa kila Jumanne.", "Biuro mamy w Krakowie.", "Mhasibu wangu anaitwa Zawadi. Jibu OK tu.", "No trabajo los lunes.", "Het kantoor is op vrijdag dicht.", "Мой офис находится в Риге."])
      expect(worthExtracting(message)).toBe(true);
    for (const message of ["ok", "gracias", "Show three logos", "What is 17 times 23?", "Fix the typo on line 3"])
      expect(worthExtracting(message)).toBe(false);
  });

  it("keeps only complete, short facts", () => {
    expect(parseFacts('```json\n[{"entity":"user","relation":"lives in","attribute":"Haifa"},{"entity":"x"},{"entity":"a","relation":"b","attribute":"' + "z".repeat(201) + '"}]\n```'))
      .toEqual([{ entity: "user", relation: "lives in", attribute: "Haifa" }]);
    expect(parseFacts("nothing here")).toEqual([]);
  });

  it("saves what the model found, for the person who said it, and calls nothing otherwise", async () => {
    const complete = vi.fn(async () => '[{"entity":"user","relation":"ships on","attribute":"Fridays"}]');
    const remember = vi.fn(async () => ({}));
    expect(await extractAndRemember({ message: "We ship on Fridays", userId: "alex", complete, remember })).toBe(1);
    expect(remember).toHaveBeenCalledWith({ entity: "user", relation: "ships on", attribute: "Fridays", userId: "alex", text: "user ships on Fridays" });
    expect(await extractAndRemember({ message: "What is 2+2?", userId: "alex", complete, remember })).toBe(0);
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
