// Can this input go ahead without asking the person again? Only when the page's own structure shows it does nothing
// but look around or move between pages. Anything that cannot be told apart is "ask".
import { execFile } from "node:child_process";

const CDP = "http://127.0.0.1:9222";
const SAFE_KEYS = new Set(["Tab", "shift+Tab", "Escape", "Up", "Down", "Left", "Right", "Page_Up", "Page_Down", "Home", "End", "ctrl+l", "ctrl+t"]);

const xdo = (args) => new Promise((done, fail) => execFile("xdotool", args, { timeout: 5000 }, (error, out) => error ? fail(error) : done(String(out))));
const shellVars = (text) => Object.fromEntries(text.trim().split("\n").map((line) => line.split("=")));

/** Runs inside the page: the point in the page's own coordinates, or null when it is outside the page. */
function pagePoint(x, y) {
  const px = x - window.screenX - (window.outerWidth - window.innerWidth) / 2, py = y - window.screenY - (window.outerHeight - window.innerHeight);
  return window.devicePixelRatio !== 1 || px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight ? null : [Math.floor(px), Math.floor(py)];
}

/** Runs on the element under the point. "plain" is neither a link nor a text field. */
function judge() {
  const first = this.nodeType === 1 ? this : this.parentElement;
  if (!first || first.ownerDocument !== document) return { safe: false };
  const chain = [];
  for (let el = first; el; el = el.parentElement || el.getRootNode().host) chain.push(el);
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
  return { safe: getComputedStyle(first).cursor !== "pointer", plain: true };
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

const ACTING = /^(click|mousedown|mouseup|pointerdown|pointerup|touchstart|touchend|auxclick)$/;

async function judgeAt(page, x, y) {
  // A world of our own: the same document, but nothing the page's scripts have redefined.
  const { frameTree } = await page.send("Page.getFrameTree");
  const { executionContextId: contextId } = await page.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "inspect" });
  const evaluate = async (expression) => (await page.send("Runtime.evaluate", { contextId, expression, returnByValue: true })).result.value;
  const point = await evaluate(`(${pagePoint})(${x},${y})`);
  if (!point) return false;
  // The browser's own hit test, which also sees inside closed shadow trees.
  const { backendNodeId } = await page.send("DOM.getNodeForLocation", { x: point[0], y: point[1] });
  const { object } = await page.send("DOM.resolveNode", { backendNodeId, executionContextId: contextId });
  const on = async (objectId, functionDeclaration, byValue) => (await page.send("Runtime.callFunctionOn", { objectId, functionDeclaration, returnByValue: byValue })).result;
  const verdict = (await on(object.objectId, String(judge), true)).value;
  if (!verdict?.safe) return false;
  // Handlers added by script are not visible in the page's text, so the browser is asked for them.
  // Listeners are only listed through the page's own view of a node; asking for them runs nothing of the page's.
  const listening = async (objectId) => (await page.send("DOMDebugger.getEventListeners", { objectId })).listeners.some((one) => ACTING.test(one.type));
  const acts = async (objectId) => {
    const { node } = await page.send("DOM.describeNode", { objectId });
    return listening((await page.send("DOM.resolveNode", { backendNodeId: node.backendNodeId })).object.objectId);
  };
  let node = await on(object.objectId, "function(){return this.nodeType===1?this:this.parentElement}", false);
  for (let depth = 0; node.objectId && depth < 200; depth++) {
    if (["HTMLBodyElement", "HTMLHtmlElement"].includes(node.className)) break;
    if (await acts(node.objectId)) return false;
    node = await on(node.objectId, "function(){return this.parentElement||this.getRootNode().host||null}", false);
  }
  // Text that is neither a link nor a field does nothing only if nothing is listening further out either.
  if (verdict.plain) {
    for (const expression of ["document.body", "document.documentElement"]) {
      const { result } = await page.send("Runtime.evaluate", { contextId, expression });
      if (result.objectId && await acts(result.objectId)) return false;
    }
    // These two names cannot be redefined by a page.
    for (const expression of ["document", "window"]) if (await listening((await page.send("Runtime.evaluate", { expression })).result.objectId)) return false;
  }
  return true;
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
    return await judgeAt(shown[0], x, y);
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
