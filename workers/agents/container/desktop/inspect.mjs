// Can this input go ahead without asking the person again? Only when the page's own structure shows it does nothing
// but look around or move between pages. Anything that cannot be told apart is "ask".
import { execFile } from "node:child_process";

const CDP = "http://127.0.0.1:9222";
const SAFE_KEYS = new Set(["Tab", "shift+Tab", "Escape", "Up", "Down", "Left", "Right", "Page_Up", "Page_Down", "Home", "End", "ctrl+l", "ctrl+t"]);

const xdo = (args) => new Promise((done, fail) => execFile("xdotool", args, { timeout: 5000 }, (error, out) => error ? fail(error) : done(String(out))));
const shellVars = (text) => Object.fromEntries(text.trim().split("\n").map((line) => line.split("=")));

/** Runs inside the page: what is under the point, as the chain of elements from it up to the document. */
function chainAt(x, y) {
  const left = window.screenX + (window.outerWidth - window.innerWidth) / 2, top = window.screenY + (window.outerHeight - window.innerHeight);
  const px = x - left, py = y - top;
  if (window.devicePixelRatio !== 1 || px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight) return null;
  let el = document.elementFromPoint(px, py);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(px, py); if (!inner || inner === el) break; el = inner; }
  const chain = [];
  for (; el; el = el.parentElement || el.getRootNode().host) chain.push(el);
  return chain;
}

/** Runs inside the page on that chain. */
function judge() {
  const chain = this, first = chain[0];
  if (!first) return { safe: false };
  if (["IFRAME", "FRAME", "EMBED", "OBJECT", "CANVAS", "VIDEO"].includes(first.tagName)) return { safe: false };
  const acting = ["button", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio", "switch", "option", "combobox", "slider"];
  const typed = ["text", "search", "email", "url", "tel", "number", "password"];
  let link, field;
  for (const el of chain) {
    if (["onclick", "onmousedown", "onmouseup", "onpointerdown", "onpointerup", "ontouchstart"].some((name) => el.hasAttribute(name))) return { safe: false };
    if (["BUTTON", "SELECT", "OPTION", "LABEL", "SUMMARY", "AREA"].includes(el.tagName) || acting.includes(el.getAttribute("role"))) return { safe: false };
    if (el.tagName === "INPUT") { if (!typed.includes(el.type)) return { safe: false }; field = el; }
    if (el.tagName === "TEXTAREA" || el.isContentEditable) field = field || el;
    if (el.tagName === "A" && el.hasAttribute("href")) link = link || el;
  }
  if (link) {
    const href = link.getAttribute("href").trim();
    if (!/^https?:$/.test(link.protocol) || href === "#" || link.hasAttribute("download") || link.hasAttribute("data-method")) return { safe: false };
    const words = [link.textContent, link.getAttribute("aria-label"), link.title, decodeURI(link.pathname + link.search)].join(" ").replace(/[_\-/=&?.+]/g, " ");
    return { safe: !/\b(delete|remove|log ?out|sign ?(out|in|up)|log ?in|pay|buy|order|checkout|purchase|subscribe|unsubscribe|confirm|approve|accept|agree|send|submit|post|publish|cancel|donate|transfer|share|follow)\b/i.test(words) };
  }
  if (field) return { safe: true };
  return { safe: getComputedStyle(first).cursor !== "pointer" };
}

/** One connection to one tab. */
async function connect(url) {
  const socket = new WebSocket(url), waiting = new Map();
  let next = 0;
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("cdp_failed")); });
  socket.onmessage = (event) => { const reply = JSON.parse(event.data); waiting.get(reply.id)?.(reply); };
  const send = (method, params = {}) => new Promise((done, fail) => {
    const id = ++next, timer = setTimeout(() => fail(new Error("cdp_timeout")), 4000);
    waiting.set(id, (reply) => { clearTimeout(timer); waiting.delete(id); if (reply.error || reply.result?.exceptionDetails) fail(new Error("cdp_failed")); else done(reply.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return { send, close: () => socket.close() };
}

async function safeClick(x, y) {
  // The window under the pointer has to be the browser page's own window: not another app, a menu or a prompt.
  await xdo(["mousemove", "--sync", String(x), String(y)]);
  const { WINDOW } = shellVars(await xdo(["getmouselocation", "--shell"]));
  const box = shellVars(await xdo(["getwindowgeometry", "--shell", WINDOW]));
  const tabs = (await (await fetch(`${CDP}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).filter((tab) => tab.type === "page");
  const open = [];
  try {
    const shown = [];
    for (const tab of tabs.slice(0, 20)) {
      const page = await connect(tab.webSocketDebuggerUrl);
      open.push(page);
      const { result } = await page.send("Runtime.evaluate", { returnByValue: true,
        expression: "[document.visibilityState, screenX, screenY, outerWidth, outerHeight]" });
      const [state, left, top, width, height] = result.value;
      if (state === "visible" && Math.abs(left - box.X) <= 12 && Math.abs(top - box.Y) <= 32 && Math.abs(width - box.WIDTH) <= 12 && Math.abs(height - box.HEIGHT) <= 32) shown.push(page);
    }
    if (shown.length !== 1) return false;
    const page = shown[0];
    const { result: chain } = await page.send("Runtime.evaluate", { expression: `(${chainAt})(${x},${y})` });
    if (!chain.objectId) return false;
    const { result: verdict } = await page.send("Runtime.callFunctionOn", { objectId: chain.objectId, functionDeclaration: String(judge), returnByValue: true });
    if (!verdict.value?.safe) return false;
    // Handlers added by script are not visible in the page's text, so the browser is asked for them.
    const { result: nodes } = await page.send("Runtime.getProperties", { objectId: chain.objectId, ownProperties: true });
    for (const node of nodes.filter((item) => /^\d+$/.test(item.name) && item.value?.objectId)) {
      if (["HTMLBodyElement", "HTMLHtmlElement"].includes(node.value.className)) continue;
      const { listeners } = await page.send("DOMDebugger.getEventListeners", { objectId: node.value.objectId });
      if (listeners.some((one) => /^(click|mousedown|mouseup|pointerdown|pointerup|touchstart|touchend|auxclick)$/.test(one.type))) return false;
    }
    return true;
  } finally { for (const page of open) page.close(); }
}

export async function inputIsSafe(input) {
  try {
    if (input?.type === "move" || input?.type === "scroll" || input?.type === "right_click") return true;
    if (input?.type === "key") return SAFE_KEYS.has(input.key);
    if (input?.type !== "click" || !Number.isInteger(input.x) || !Number.isInteger(input.y) || input.x < 0 || input.y < 0) return false;
    return await safeClick(input.x, input.y);
  } catch { return false; }
}
