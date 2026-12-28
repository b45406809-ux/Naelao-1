import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureScreen, screenInput, sendScreenInput } from "../src/screen.mjs";

const screen = { width: 800, height: 600 };
test("input outside the screen, unknown kinds and shell-like key names are refused", () => {
  for (const bad of [{ type: "click" }, { type: "click", x: 800, y: 0 }, { type: "click", x: -1, y: 0 }, { type: "move", x: 1.5, y: 2 },
    { type: "launch" }, { type: "type", text: "" }, { type: "key", key: "a; rm -rf" }, { type: "scroll", direction: "left" }])
    assert.throws(() => screenInput(bad, screen), JSON.stringify(bad));
  assert.deepEqual(screenInput({ type: "click", x: 3, y: 4, extra: "dropped" }, screen), { type: "click", x: 3, y: 4 });
});

const tools = ["/usr/bin/Xvfb", "/usr/bin/xdotool", "/usr/bin/import", "/usr/bin/xterm"];
test("a real X11 display: picture, move, click and typing", { skip: process.platform !== "linux" || !tools.every((tool) => existsSync(tool)) }, async (t) => {
  const display = ":93", dir = await mkdtemp(join(tmpdir(), "naelao-x-"));
  const server = spawn("Xvfb", [display, "-screen", "0", "800x600x24"], { stdio: "ignore" });
  const previous = process.env.DISPLAY;
  process.env.DISPLAY = display;
  let terminal;
  t.after(async () => { terminal?.kill(); server.kill(); process.env.DISPLAY = previous; await rm(dir, { recursive: true, force: true }); });
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  for (let i = 0; i < 50 && !existsSync("/tmp/.X11-unix/X93"); i += 1) await wait(100);
  const file = join(dir, "typed.txt");
  terminal = spawn("xterm", ["-geometry", "100x40+0+0", "-e", "sh", "-c", `cat > ${file}`], { stdio: "ignore" });
  await wait(2000);
  const before = await captureScreen({ platform: "linux" });
  assert.deepEqual([before.width, before.height, before.mime], [800, 600, "image/jpeg"]);
  assert.equal(Buffer.from(before.data, "base64").subarray(0, 2).toString("hex"), "ffd8");
  await sendScreenInput({ type: "click", x: 100, y: 100 }, { platform: "linux" });
  assert.match(execFileSync("xdotool", ["getmouselocation"]).toString(), /x:100 y:100 /);
  await sendScreenInput({ type: "type", text: "hello from naelao $(id)" }, { platform: "linux" });
  await sendScreenInput({ type: "key", key: "Return" }, { platform: "linux" });
  await wait(1000);
  assert.equal(await readFile(file, "utf8"), "hello from naelao $(id)\n");
  const after = await captureScreen({ platform: "linux" });
  assert.notEqual(after.data, before.data);
});
