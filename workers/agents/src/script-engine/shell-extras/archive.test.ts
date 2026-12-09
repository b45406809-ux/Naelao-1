import { zipSync } from "fflate";
import { Bash, InMemoryFs, defineCommand } from "just-bash/browser";
import { describe, expect, it } from "vitest";
import { buildTar, createTarCommand, createUnzipCommand, createZipCommand } from "./archive.js";

const setup = () => {
  const fs = new InMemoryFs({ "/w/dir/a.txt": "alpha\n", "/w/dir/sub/b.txt": "beta\n" });
  const sh = new Bash({ fs, cwd: "/w", customCommands: [createTarCommand(defineCommand), createZipCommand(defineCommand), createUnzipCommand(defineCommand)] });
  return { fs, sh };
};

describe("tar", () => {
  it("round-trips a gzipped directory", async () => {
    const { sh } = setup();
    const r = await sh.exec("tar -czf out.tgz dir && rm -r dir && tar -xzf out.tgz && cat dir/a.txt dir/sub/b.txt");
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("alpha\nbeta\n");
  });
  it("lists members and supports old-style flags, -C and stdout/stdin", async () => {
    const { sh } = setup();
    expect((await sh.exec("tar cf out.tar dir && tar -tf out.tar")).stdout).toBe("dir/\ndir/a.txt\ndir/sub/\ndir/sub/b.txt\n");
    const piped = await sh.exec("tar -czf - dir | tar -xzf - -C /w/dest 2>&1; mkdir -p dest2 && tar -czf - dir | tar -xzf - -C dest2 && cat dest2/dir/a.txt");
    expect(piped.stdout).toBe("alpha\n");
    expect((await sh.exec("tar -xf out.tar dir/sub/b.txt -C dest2 && ls dest2/dir")).stdout).toBe("a.txt\nsub\n");
  });
  it("keeps long names and verbose output", async () => {
    const { sh } = setup();
    const long = `${"d".repeat(60)}/${"e".repeat(60)}`;
    const r = await sh.exec(`mkdir -p ${long} && echo x > ${long}/f.txt && tar -cvf l.tar ${"d".repeat(60)} && rm -r ${"d".repeat(60)} && tar -xf l.tar && cat ${long}/f.txt`);
    expect(r.stdout).toContain(`${long}/f.txt`);
    expect(r.stdout.endsWith("x\n")).toBe(true);
  });
  it("rejects traversal and absolute members without writing", async () => {
    const { fs, sh } = setup();
    for (const name of ["../evil.txt", "/abs.txt", "ok/../../evil.txt"]) {
      await fs.writeFile("/w/bad.tar", buildTar([{ name: "fine.txt", dir: false, data: new Uint8Array([1]), mode: 0o644, mtime: 0 }, { name, dir: false, data: new Uint8Array([1]), mode: 0o644, mtime: 0 }]));
      const r = await sh.exec("mkdir -p x && tar -xf bad.tar -C x");
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain("refusing");
      expect(await fs.exists("/w/x/fine.txt")).toBe(false);
      expect(await fs.exists("/w/evil.txt")).toBe(false);
    }
  });
  it("fails on corrupt archives and missing mode", async () => {
    const { sh } = setup();
    expect((await sh.exec("echo junk > j.tar && tar -tf j.tar")).exitCode).toBe(2);
    expect((await sh.exec("tar -f x.tar")).stderr).toContain("must specify");
  });
});

describe("zip / unzip", () => {
  it("zips recursively, lists and extracts", async () => {
    const { sh } = setup();
    const z = await sh.exec("zip -r a.zip dir && unzip -l a.zip");
    expect(z.stdout).toContain("dir/a.txt");
    expect(z.stdout).toContain("dir/sub/b.txt");
    expect(z.stdout).toContain("4 files");
    const r = await sh.exec("rm -r dir && unzip -q a.zip -d out && cat out/dir/a.txt out/dir/sub/b.txt");
    expect(r.stdout).toBe("alpha\nbeta\n");
    const again = await sh.exec("unzip -q a.zip -d out");
    expect(again.stderr).toContain("not replacing");
    expect((await sh.exec("unzip -o a.zip -d out")).stderr).toBe("");
  });
  it("supports Info-ZIP name-only listing without inflating entries", async () => {
    const { sh, fs } = setup();
    const result = await sh.exec("zip -q names.zip dir/a.txt && unzip -Z1 names.zip");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("dir/a.txt\n");
    await sh.exec("rm /w/dir/a.txt");
    const listing = await sh.exec("unzip -Z1 names.zip");
    expect(listing.stdout).toBe("dir/a.txt\n");
    expect(await fs.exists("/w/dir/a.txt")).toBe(false);
    expect(await fs.exists("/w/names.zip")).toBe(true);
  });
  it("rejects traversal entries", async () => {
    const { fs, sh } = setup();
    await fs.writeFile("/w/evil.zip", zipSync({ "../evil.txt": new Uint8Array([1]) }));
    const r = await sh.exec("unzip evil.zip -d out");
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("refusing");
    expect(await fs.exists("/w/evil.txt")).toBe(false);
  });
  it("enforces the entry limit", async () => {
    const { fs, sh } = setup();
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < 10_001; i++) many[`f${i}`] = new Uint8Array(0);
    await fs.writeFile("/w/many.zip", zipSync(many));
    const r = await sh.exec("unzip -l many.zip");
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain("too many entries");
  });
});
