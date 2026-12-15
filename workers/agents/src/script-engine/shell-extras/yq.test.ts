import { Bash, InMemoryFs, defineCommand } from "just-bash/browser";
import { describe, expect, it } from "vitest";
import { createYqCommand } from "./yq.js";

const files = {
  "/w/f.yaml": "a:\n  b: hello\n  list: [1, 2, 3]\nv: 1\n",
  "/w/f.toml": 'title = "x"\n[owner]\nname = "n"\n',
  "/w/f.json": '{"k":{"z":[1,2]}}',
};
const shell = () => new Bash({ fs: new InMemoryFs(files), cwd: "/w", customCommands: [createYqCommand(defineCommand)] });

describe("yq", () => {
  it("reads paths and raw strings", async () => {
    const sh = shell();
    expect((await sh.exec("yq '.a.b' f.yaml")).stdout).toBe("hello\n");
    expect((await sh.exec("yq '.a.list[1]' f.yaml")).stdout).toBe("2\n");
    expect((await sh.exec("yq -o json '.a.list' f.yaml")).stdout).toBe("[\n  1,\n  2,\n  3\n]\n");
    expect((await sh.exec("yq '.a | keys' f.yaml")).stdout).toBe("- b\n- list\n");
  });
  it("converts toml to json", async () => {
    const r = await shell().exec("yq -o json . f.toml");
    expect(JSON.parse(r.stdout)).toEqual({ title: "x", owner: { name: "n" } });
  });
  it("edits in place", async () => {
    const sh = shell();
    expect((await sh.exec("yq -i '.v = 2' f.yaml && cat f.yaml")).stdout).toContain("v: 2");
    expect((await sh.exec("yq '.a.b' f.yaml")).stdout).toBe("hello\n");
  });
  it("reads stdin with explicit input format", async () => {
    const r = await shell().exec("cat f.json | yq -p json -o yaml .");
    expect(r.stdout).toBe("k:\n  z:\n    - 1\n    - 2\n");
    expect((await shell().exec("cat f.json | yq -p json -o toml .k.z")).exitCode).toBe(1);
  });
  it("reports expression errors", async () => {
    const r = await shell().exec("yq '.a |' f.yaml");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("yq:");
  });
});
