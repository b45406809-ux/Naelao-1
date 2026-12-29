import { describe, expect, it } from "vitest";
import { interceptPlatformWords } from "./virtual-cli.js";

describe("platform commands run from a shell script", () => {
  it("keeps the JSON of --params when only the unquoted words are handed over", () => {
    expect(interceptPlatformWords(["naelao", "op", "environment.status", "--params", "{}"]))
      .toEqual({ operation: "environment.status", params: {} });
    expect(interceptPlatformWords(["naelao", "op", "environment.execute", "--params", '{"command":"echo \'a b\'","job":true}']))
      .toEqual({ operation: "environment.execute", params: { command: "echo 'a b'", job: true } });
    expect(() => interceptPlatformWords(["naelao", "op", "environment.status", "--params"])).toThrow("must be a JSON object");
  });
});
