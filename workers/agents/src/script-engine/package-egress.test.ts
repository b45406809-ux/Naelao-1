import { describe, expect, it } from "vitest";
import { isPackageDownload, isTrustedPackageUrl, TRUSTED_PACKAGE_HOSTS } from "./package-egress.js";

describe("trusted package egress host policy", () => {
  it("permits HTTPS only for exact package-source hostnames", () => {
    for (const host of TRUSTED_PACKAGE_HOSTS) expect(isTrustedPackageUrl(`https://${host}/package`)).toBe(true);
    expect(isTrustedPackageUrl("http://registry.npmjs.org/package")).toBe(false);
    expect(isTrustedPackageUrl("https://registry.npmjs.org:444/package")).toBe(false);
    expect(isTrustedPackageUrl("https://user@registry.npmjs.org/package")).toBe(false);
    expect(isTrustedPackageUrl("https://evil-registry.npmjs.org/package")).toBe(false);
    expect(isTrustedPackageUrl("https://registry.npmjs.org.evil.example/package")).toBe(false);
    expect(isTrustedPackageUrl("https://example.com/package")).toBe(false);
  });
});

describe("trusted package egress is download only (spec Part 29)", () => {
  const allowed = (method: string, url: string) => isPackageDownload(new Request(url, { method }));

  it("lets installs and clones through", () => {
    for (const url of [
      "https://registry.npmjs.org/left-pad", "https://registry.npmjs.org/@types%2fnode", "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz",
      "https://pypi.org/simple/pandas/", "https://files.pythonhosted.org/packages/ab/cd/pandas-2.2.0-cp312-manylinux.whl",
      "https://index.crates.io/se/rd/serde", "https://static.crates.io/crates/serde/serde-1.0.0.crate",
      "https://github.com/owner/repo/info/refs?service=git-upload-pack", "https://codeload.github.com/owner/repo/tar.gz/refs/heads/main",
      "https://raw.githubusercontent.com/owner/repo/main/file.txt", `https://objects.githubusercontent.com/asset/1?X-Amz-Signature=${"a".repeat(900)}`,
    ]) expect(allowed("GET", url), url).toBe(true);
    expect(allowed("HEAD", "https://registry.npmjs.org/left-pad")).toBe(true);
    expect(allowed("POST", "https://github.com/owner/repo.git/git-upload-pack")).toBe(true);
    expect(allowed("POST", "https://github.com/owner/repo/git-upload-pack")).toBe(true);
  });

  it("refuses every way of sending data out", () => {
    for (const [method, url] of [
      // GitHub: a push, by either of its two requests, and anything else that writes.
      ["POST", "https://github.com/owner/repo.git/git-receive-pack"],
      ["GET", "https://github.com/owner/repo.git/info/refs?service=git-receive-pack"],
      ["POST", "https://github.com/owner/repo/issues"], ["POST", "https://github.com/owner/repo.git/info/lfs/objects/batch"],
      ["POST", "https://github.com/owner/repo.git/git-upload-pack?data=x"],
      // npm and PyPI: publishing, and npm's audit, which posts the dependency list.
      ["PUT", "https://registry.npmjs.org/my-package"], ["POST", "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk"],
      ["PUT", "https://registry.npmjs.org/-/user/org.couchdb.user:me"], ["POST", "https://pypi.org/legacy/"],
      ["DELETE", "https://registry.npmjs.org/my-package/-rev/1"], ["PUT", "https://raw.githubusercontent.com/o/r/main/f"],
      // Data carried in the address.
      ["GET", "https://registry.npmjs.org/-/v1/search?text=secret"], ["GET", "https://github.com/search?q=secret"],
      ["GET", "https://raw.githubusercontent.com/o/r/main/f?d=secret"], ["GET", `https://pypi.org/simple/${"a".repeat(2000)}/`],
    ] as const) expect(allowed(method, url), `${method} ${url}`).toBe(false);
  });
});
