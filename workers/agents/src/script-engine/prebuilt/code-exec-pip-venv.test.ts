import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PIP_VENV_KEY_SOURCE } from "./code-exec.js";

// The key function is the exact source embedded in the Python harness (D08.8.5), so this tests the
// shipped logic rather than a copy. It only needs `createHash`, which the harness imports from node:crypto.
const pipVenvKey = new Function("createHash", `${PIP_VENV_KEY_SOURCE}\nreturn pipVenvKey;`)(createHash) as (deps: string[]) => string;

describe("pip venv cache key (D08.8.5)", () => {
  it("is independent of dependency order", () => {
    expect(pipVenvKey(["pandas==2.2.0", "requests==2.31.0"])).toBe(pipVenvKey(["requests==2.31.0", "pandas==2.2.0"]));
  });

  it("normalises project names per PEP 503", () => {
    const key = pipVenvKey(["requests-toolbelt"]);
    expect(pipVenvKey(["Requests_Toolbelt"])).toBe(key);
    expect(pipVenvKey(["requests.toolbelt"])).toBe(key);
    expect(pipVenvKey(["REQUESTS__TOOLBELT"])).toBe(key);
  });

  it("ignores whitespace and specifier order, and collapses duplicates", () => {
    expect(pipVenvKey(["requests == 2.31.0"])).toBe(pipVenvKey(["requests==2.31.0"]));
    expect(pipVenvKey(["numpy>=1,<2"])).toBe(pipVenvKey(["numpy<2, >=1"]));
    expect(pipVenvKey(["pandas", "pandas"])).toBe(pipVenvKey(["pandas"]));
  });

  it("treats equivalent PEP 440 release numbers as the same version", () => {
    expect(pipVenvKey(["requests==2.31"])).toBe(pipVenvKey(["requests==2.31.0"]));
    expect(pipVenvKey(["requests==v2.31.0"])).toBe(pipVenvKey(["requests==2.31.0"]));
    expect(pipVenvKey(["requests==02.31.0"])).toBe(pipVenvKey(["requests==2.31.0"]));
  });

  it("sorts and normalises extras", () => {
    expect(pipVenvKey(["requests[socks,security]"])).toBe(pipVenvKey(["requests[security,socks]"]));
    expect(pipVenvKey(["Requests[Socks]"])).toBe(pipVenvKey(["requests[socks]"]));
  });

  it("gives different dependency sets different keys", () => {
    const keys = [
      pipVenvKey(["pandas"]),
      pipVenvKey(["pandas==2.2.0"]),
      pipVenvKey(["pandas==2.2.1"]),
      pipVenvKey(["requests==2.31.0"]),
      pipVenvKey(["pandas", "requests==2.31.0"]),
      pipVenvKey(["numpy"]),
      pipVenvKey(["numpy>=1"]),
      pipVenvKey(["numpy>1"]),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("produces a filesystem-safe key of fixed length for any input", () => {
    for (const deps of [["pandas"], ["../../etc/passwd"], ["a b/c\\d:e*?\"<>|"], ["x".repeat(5000)], ["numpy>=1;python_version>'3.8'"]]) {
      expect(pipVenvKey(deps)).toMatch(/^[a-f0-9]{32}$/);
    }
  });
});
