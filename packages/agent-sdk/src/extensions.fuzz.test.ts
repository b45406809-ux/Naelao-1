import { describe, expect, it } from "vitest";
import { validateExtensionManifest } from "./extensions.js";

// Deterministic PRNG so a failure reproduces from the iteration index.
function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const base = { id: "ext-safe", version: "1.0.0", permissions: ["alarms"], tools: [], maxRetries: 0 };
const modular = { id: "ext_safe", type: "extension", declaredPermissions: ["repo.read"], capabilityRequirements: ["repo.read"], gadgets: [], daemons: [], commands: [] };
const keyPool = ["id", "type", "version", "bundle", "declaredPermissions", "capabilityRequirements", "gadgets", "daemons", "commands",
  "resourceRequirements", "shared_filesystem", "kernel", "kernelOverride", "bundle.primitives", "__proto__", "constructor", "name", "schemaVersion",
  "dependencies", "manifestSha256", "widgetSubscriptions", "containers", "networkPolicy"];
const scalarPool: unknown[] = [null, undefined, 0, -1, 1e9, NaN, true, false, "", "ext_safe", "../escape", "a".repeat(5000), "1.0.0", "\u0000", "ext_BAD ID"];

function randomValue(next: () => number, depth: number): unknown {
  const pick = next();
  if (depth > 3 || pick < 0.5) return scalarPool[Math.floor(next() * scalarPool.length)];
  if (pick < 0.75) return Array.from({ length: Math.floor(next() * 4) }, () => randomValue(next, depth + 1));
  const object: Record<string, unknown> = {};
  const count = Math.floor(next() * 4);
  for (let index = 0; index < count; index += 1) object[keyPool[Math.floor(next() * keyPool.length)]!] = randomValue(next, depth + 1);
  return object;
}

function mutate(next: () => number): Record<string, unknown> {
  const candidate: Record<string, unknown> = { ...base };
  const edits = 1 + Math.floor(next() * 4);
  for (let edit = 0; edit < edits; edit += 1) {
    const key = keyPool[Math.floor(next() * keyPool.length)]!;
    if (next() < 0.2) delete candidate[key];
    else candidate[key] = randomValue(next, 0);
  }
  return candidate;
}

// Validation failures are Errors with a validator message (`invalid_extension_manifest:...`, `invalid extension identity`).
// A TypeError, RangeError or ReferenceError means an unguarded read on attacker-controlled input.
function assertValidationFailure(error: unknown, iteration: number) {
  expect(error, `iteration ${iteration}`).toBeInstanceOf(Error);
  expect(error, `iteration ${iteration}`).not.toBeInstanceOf(TypeError);
  expect(error, `iteration ${iteration}`).not.toBeInstanceOf(RangeError);
  expect(error, `iteration ${iteration}`).not.toBeInstanceOf(ReferenceError);
  // A JS engine crash leaks its own wording; validation messages never do.
  expect((error as Error).message, `iteration ${iteration}`).not.toMatch(/Cannot read|is not a function|of undefined|of null|undefined is not/);
}

describe("extension manifest fuzz (D17 E1.a)", () => {
  it("never throws an uncoded error on 10,000 mutated manifests", () => {
    const next = prng(0x17e1a);
    for (let iteration = 0; iteration < 10_000; iteration += 1) {
      const candidate = mutate(next);
      try {
        validateExtensionManifest(candidate, {});
      } catch (error) {
        assertValidationFailure(error, iteration);
      }
    }
  });

  it("accepts the unmodified base manifest", () => {
    expect(() => validateExtensionManifest(base, {})).not.toThrow();
  });

  it("rejects an unknown top-level key on the modular manifest path", () => {
    expect(() => validateExtensionManifest({ ...modular, unexpectedField: true }, { gatekeeperCapabilities: [] })).toThrow(/unknown_field:unexpectedField/);
  });

  it("rejects kernel override attempts on the modular manifest path", () => {
    expect(() => validateExtensionManifest({ ...modular, kernel: { replace: true } }, { gatekeeperCapabilities: [] })).toThrow();
    expect(() => validateExtensionManifest({ ...modular, systemPromptLayers: ["replace"] }, { gatekeeperCapabilities: [] })).toThrow();
  });

  // Found by this test: the legacy branch (manifests with a version key) returned before rejectKernelOverrides ran.
  it("rejects kernel override attempts on the legacy manifest path", () => {
    expect(() => validateExtensionManifest({ ...base, bypassWriteGuard: true }, {})).toThrow();
    expect(() => validateExtensionManifest({ ...base, nested: { systemPromptLayers: ["replace"] } }, {})).toThrow();
  });

  it("does not let a __proto__ key pollute prototypes", () => {
    const payload = JSON.parse('{"__proto__":{"polluted":"yes"}}');
    try { validateExtensionManifest({ ...base, ...payload }, {}); } catch { /* rejection is acceptable */ }
    try { validateExtensionManifest({ ...modular, ...payload }, { gatekeeperCapabilities: [] }); } catch { /* rejection is acceptable */ }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
