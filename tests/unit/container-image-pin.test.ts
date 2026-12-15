import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("agent sandbox container base images", () => {
  it("pins the single sandbox image to the audited Node digest", () => {
    const digest = "sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392";
    for (const file of ["Dockerfile.sandbox"]) {
      const dockerfile = readFileSync(new URL(`../../workers/agents/${file}`, import.meta.url), "utf8");
      expect(dockerfile.match(/^FROM\s+(.+)$/m)?.[1]).toBe(`node:22-slim@${digest}`);
    }
  });

  it("ships the binaries behind the base image capabilities and no retired specialist Dockerfiles", () => {
    const dockerfile = readFileSync(new URL("../../workers/agents/Dockerfile.sandbox", import.meta.url), "utf8");
    expect(dockerfile).toMatch(/\bffmpeg\b/);
    expect(dockerfile).toMatch(/\bpoppler-utils\b/);
    for (const retired of ["Dockerfile.toolsandbox", "Dockerfile.documents", "Dockerfile.media"])
      expect(existsSync(new URL(`../../workers/agents/${retired}`, import.meta.url))).toBe(false);
  });
});
