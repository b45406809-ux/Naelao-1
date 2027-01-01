// D16.M12: the screen of a connected computer. One picture or one input per request, through the platform's own tools,
// never through a shell. Coordinates are screen pixels; the picture may be smaller than the screen.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PICTURE_WIDTH = 1280;
const KEY = /^[A-Za-z0-9_]{1,24}(\+[A-Za-z0-9_]{1,24}){0,3}$/;

const run = (command, args, { signal, env } = {}) => new Promise((done, fail) => {
  execFile(command, args, { signal, encoding: "buffer", maxBuffer: 16 * 1048576, ...(env ? { env: { ...process.env, ...env } } : {}) }, (error, stdout) => {
    if (!error) return done(stdout);
    fail(new Error(error.code === "ENOENT" ? `bridge_screen_tool_missing: install ${command}` : `bridge_screen_failed: ${command}`));
  });
});

const windowsSize = `Add-Type -AssemblyName System.Windows.Forms; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen`;
const windowsCapture = `${windowsSize}; Add-Type -AssemblyName System.Drawing
$full=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($full)
$g.CopyFromScreen($b.Left,$b.Top,0,0,$full.Size)
$w=[Math]::Min($b.Width,${PICTURE_WIDTH}); $h=[int]($b.Height*$w/$b.Width); $small=New-Object System.Drawing.Bitmap $full,$w,$h
$m=New-Object System.IO.MemoryStream; $small.Save($m,[System.Drawing.Imaging.ImageFormat]::Jpeg)
Write-Output "$($b.Width) $($b.Height) $([Convert]::ToBase64String($m.ToArray()))"`;
// The values arrive in environment variables, so nothing typed by a person or a bot is ever part of the script.
const windowsInput = `${windowsSize}
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);' -Name U -Namespace N
if ($env:NB_X) { [N.U]::SetCursorPos($b.Left+[int]$env:NB_X, $b.Top+[int]$env:NB_Y) | Out-Null }
switch ($env:NB_TYPE) {
  'click' { [N.U]::mouse_event(2,0,0,0,0); [N.U]::mouse_event(4,0,0,0,0) }
  'double_click' { 1..2 | % { [N.U]::mouse_event(2,0,0,0,0); [N.U]::mouse_event(4,0,0,0,0) } }
  'right_click' { [N.U]::mouse_event(8,0,0,0,0); [N.U]::mouse_event(16,0,0,0,0) }
  'scroll' { [N.U]::mouse_event(2048,0,0,[int]$env:NB_DELTA,0) }
  'type' { [System.Windows.Forms.SendKeys]::SendWait(($env:NB_TEXT -replace '([+^%~(){}\\[\\]])','{$1}' -replace "\`r?\`n",'{ENTER}')) }
  'key' { [System.Windows.Forms.SendKeys]::SendWait($env:NB_KEY) }
}`;
const windowsKeys = { Return: "{ENTER}", Tab: "{TAB}", Escape: "{ESC}", BackSpace: "{BACKSPACE}", Delete: "{DELETE}", Up: "{UP}", Down: "{DOWN}", Left: "{LEFT}", Right: "{RIGHT}", Home: "{HOME}", End: "{END}", Page_Up: "{PGUP}", Page_Down: "{PGDN}" };
const windowsModifiers = { ctrl: "^", alt: "%", shift: "+" };
const powershell = (script, options) => run("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], options);
const macKeys = { Return: "return", Tab: "tab", Escape: "esc", BackSpace: "delete", Delete: "fwd-delete", Up: "arrow-up", Down: "arrow-down", Left: "arrow-left", Right: "arrow-right", Home: "home", End: "end", Page_Up: "page-up", Page_Down: "page-down" };

async function size(platform, signal) {
  if (platform === "linux") {
    const [width, height] = String(await run("xdotool", ["getdisplaygeometry"], { signal })).trim().split(/\s+/).map(Number);
    return { width, height };
  }
  if (platform === "darwin") {
    const [, , width, height] = String(await run("osascript", ["-e", 'tell application "Finder" to get bounds of window of desktop'], { signal })).trim().split(/,\s*/).map(Number);
    return { width, height };
  }
  const [width, height] = String(await powershell(`${windowsSize}; Write-Output "$($b.Width) $($b.Height)"`, { signal })).trim().split(/\s+/).map(Number);
  return { width, height };
}

export async function captureScreen({ platform = process.platform, signal } = {}) {
  if (platform === "win32") {
    const [width, height, data] = String(await powershell(windowsCapture, { signal })).trim().split(/\s+/);
    return { data, mime: "image/jpeg", width: Number(width), height: Number(height) };
  }
  const screen = await size(platform, signal);
  if (platform === "linux") {
    const picture = await run("import", ["-silent", "-window", "root", "-resize", `${PICTURE_WIDTH}x>`, "-quality", "55", "jpg:-"], { signal });
    return { data: picture.toString("base64"), mime: "image/jpeg", ...screen };
  }
  const dir = await mkdtemp(join(tmpdir(), "naelao-screen-"));
  try {
    const file = join(dir, "screen.jpg");
    await run("screencapture", ["-x", "-t", "jpg", file], { signal });
    await run("sips", ["--resampleWidth", String(Math.min(PICTURE_WIDTH, screen.width)), file], { signal });
    return { data: (await readFile(file)).toString("base64"), mime: "image/jpeg", ...screen };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Checks one input against the screen's size before anything is moved or pressed. */
export function screenInput(input, screen) {
  const type = input?.type;
  if (!["move", "click", "double_click", "right_click", "scroll", "type", "key"].includes(type)) throw new Error("bridge_screen_input_invalid");
  const point = input.x !== undefined || input.y !== undefined;
  if (point && !(Number.isInteger(input.x) && Number.isInteger(input.y) && input.x >= 0 && input.y >= 0 && input.x < screen.width && input.y < screen.height))
    throw new Error("bridge_screen_input_outside");
  if (["move", "click", "double_click", "right_click"].includes(type) && !point) throw new Error("bridge_screen_input_invalid");
  if (type === "type" && !(typeof input.text === "string" && input.text.length > 0 && input.text.length <= 2000)) throw new Error("bridge_screen_input_invalid");
  if (type === "key" && !(typeof input.key === "string" && KEY.test(input.key))) throw new Error("bridge_screen_input_invalid");
  if (type === "scroll" && !["up", "down"].includes(input.direction)) throw new Error("bridge_screen_input_invalid");
  return { type, ...(point ? { x: input.x, y: input.y } : {}), ...(type === "type" ? { text: input.text } : {}),
    ...(type === "key" ? { key: input.key } : {}), ...(type === "scroll" ? { direction: input.direction } : {}) };
}

export async function sendScreenInput(input, { platform = process.platform, signal } = {}) {
  const event = screenInput(input, await size(platform, signal));
  if (platform === "linux") {
    const args = event.x === undefined ? [] : ["mousemove", "--sync", String(event.x), String(event.y)];
    if (event.type === "click") args.push("click", "1");
    if (event.type === "double_click") args.push("click", "--repeat", "2", "1");
    if (event.type === "right_click") args.push("click", "3");
    if (event.type === "scroll") args.push("click", "--repeat", "3", event.direction === "up" ? "4" : "5");
    if (event.type === "type") args.push("type", "--delay", "12", "--", event.text);
    if (event.type === "key") args.push("key", "--", event.key);
    await run("xdotool", args, { signal });
  } else if (platform === "darwin") {
    const at = event.x === undefined ? "." : `${event.x},${event.y}`;
    const clicks = { move: "m", click: "c", double_click: "dc", right_click: "rc" };
    if (clicks[event.type]) await run("cliclick", [`${clicks[event.type]}:${at}`], { signal });
    else if (event.type === "type") await run("cliclick", [`t:${event.text}`], { signal });
    else if (event.type === "key") {
      const parts = event.key.split("+"), key = parts.pop(), held = parts.map((part) => ({ ctrl: "ctrl", alt: "alt", shift: "shift", cmd: "cmd", super: "cmd" }[part]));
      if (held.some((part) => !part)) throw new Error("bridge_screen_input_invalid");
      const press = macKeys[key] ? `kp:${macKeys[key]}` : `t:${key}`;
      await run("cliclick", [...held.map((part) => `kd:${part}`), press, ...held.map((part) => `ku:${part}`)], { signal });
    } else throw new Error("bridge_screen_unsupported: scrolling is not available on macOS yet");
  } else {
    let key = "";
    if (event.type === "key") {
      const parts = event.key.split("+"), last = parts.pop(), held = parts.map((part) => windowsModifiers[part]);
      if (held.some((part) => !part) || !(windowsKeys[last] || last.length === 1)) throw new Error("bridge_screen_input_invalid");
      key = held.join("") + (windowsKeys[last] ?? last);
    }
    await powershell(windowsInput, { signal, env: { NB_TYPE: event.type, NB_X: event.x === undefined ? "" : String(event.x), NB_Y: event.y === undefined ? "" : String(event.y),
      NB_TEXT: event.text ?? "", NB_KEY: key, NB_DELTA: event.direction === "up" ? "360" : "-360" } });
  }
  return { done: event.type };
}
