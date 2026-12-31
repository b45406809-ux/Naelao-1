import { SVG_BOT, nextFocusIndex, randomId, reconnectDelayMs, repliedAfter, renderEmptyHtml, renderRowHtml, renderTailHtml, visitorTokenKey, widgetDir } from "./widget-core";
import { WidgetClient } from "./widget-client";
import type { Update } from "./widget-client";

// G-W01..W08: <naelao-chat> — zero-dependency embeddable chat web component.
// Usage: <script src="naelao-chat.js"></script>
//        <naelao-chat widget-id="wid_xxx" api-url="https://api.naelao.com"></naelao-chat>
// The website must be on the widget's list in the dashboard (D12.M8).
// Target: < 10KB gzipped. No React, no dependencies.

interface NaelaoChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

type RunStatus = "idle" | "loading" | "streaming";

const WIDGET_CSS = `
:host { display: block; font-family: system-ui, sans-serif; }
* { box-sizing: border-box; }

.widget-btn {
  position: fixed; bottom: 20px; right: 20px; z-index: 99998;
  width: 52px; height: 52px; border-radius: 50%;
  background: #4f46e5; color: #fff; border: none; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 4px 14px rgba(79,70,229,.4);
  transition: transform .15s, box-shadow .15s;
}
.widget-btn:hover { transform: scale(1.07); box-shadow: 0 6px 18px rgba(79,70,229,.5); }
.widget-btn svg { width: 24px; height: 24px; }

.panel {
  position: fixed; bottom: 84px; right: 20px; z-index: 99999;
  width: 360px; max-width: calc(100vw - 40px);
  height: 520px; max-height: calc(100vh - 120px);
  background: #fff; border-radius: 16px;
  box-shadow: 0 8px 40px rgba(0,0,0,.18);
  display: flex; flex-direction: column; overflow: hidden;
  transition: opacity .2s, transform .2s;
}
.panel[hidden] { display: none; }
@media (max-width: 480px) { .panel { inset: 0; width: 100%; max-width: 100%; height: 100dvh; max-height: 100dvh; border-radius: 0; } }

.header {
  flex-shrink: 0; padding: 12px 16px;
  background: #4f46e5; color: #fff;
  display: flex; align-items: center; gap: 10px;
}
.header-icon { width: 28px; height: 28px; border-radius: 8px; background: rgba(255,255,255,.2); display:flex; align-items:center; justify-content:center; flex-shrink:0; }
.header-icon svg { width:16px; height:16px; }
.header-title { flex:1; font-size:14px; font-weight:600; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.close-btn { background:none; border:none; color:rgba(255,255,255,.8); cursor:pointer; padding:2px; border-radius:4px; display:flex; align-items:center; justify-content:center; }
.close-btn:hover { color:#fff; background:rgba(255,255,255,.15); }
.close-btn svg { width:18px; height:18px; }

.messages { flex:1; overflow-y:auto; padding:12px 14px; display:flex; flex-direction:column; gap:8px; }
.msg-user { align-self: flex-end; max-width: 80%; background:#4f46e5; color:#fff; padding:8px 12px; border-radius:14px 14px 2px 14px; font-size:13px; line-height:1.5; white-space:pre-wrap; word-break:break-word; }
.msg-bot { align-self: flex-start; max-width: 80%; display:flex; gap:8px; align-items:flex-end; }
.bot-avatar { width:24px; height:24px; border-radius:50%; background:#e0e7ff; display:flex; align-items:center; justify-content:center; flex-shrink:0; }
.bot-avatar svg { width:14px; height:14px; color:#4f46e5; }
.bot-bubble { background:#f3f4f6; color:#111; padding:8px 12px; border-radius:14px 14px 14px 2px; font-size:13px; line-height:1.5; white-space:pre-wrap; word-break:break-word; }
.bot-bubble.streaming::after { content:'▌'; animation: blink .7s step-end infinite; }
@keyframes blink { 0%,100%{opacity:1} 50%{opacity:0} }
.typing { display:flex; gap:4px; padding:8px 12px; background:#f3f4f6; border-radius:14px 14px 14px 2px; }
.typing-dot { width:6px; height:6px; border-radius:50%; background:#9ca3af; animation: bounce 1.2s ease-in-out infinite; }
.typing-dot:nth-child(2){animation-delay:.2s;}
.typing-dot:nth-child(3){animation-delay:.4s;}
@keyframes bounce{0%,80%,100%{transform:scale(0)}40%{transform:scale(1)}}
.error-msg { align-self:stretch; font-size:12px; color:#dc2626; background:#fef2f2; padding:6px 10px; border-radius:8px; border:1px solid #fecaca; }
.notice-msg { align-self:center; font-size:12px; color:#6b7280; padding:4px 10px; text-align:center; }
.empty { flex:1; display:flex; align-items:center; justify-content:center; color:#9ca3af; font-size:13px; text-align:center; padding:20px; }

.input-area { flex-shrink:0; padding:10px 12px; border-top:1px solid #f3f4f6; display:flex; gap:8px; align-items:flex-end; }
.input-area textarea { flex:1; border:1px solid #e5e7eb; border-radius:10px; padding:8px 12px; font-size:13px; line-height:1.4; resize:none; outline:none; font-family:inherit; background:#f9fafb; min-height:36px; max-height:100px; }
.input-area textarea:focus { border-color:#6366f1; background:#fff; }
.send-btn { width:36px; height:36px; border-radius:10px; background:#4f46e5; border:none; color:#fff; cursor:pointer; display:flex; align-items:center; justify-content:center; flex-shrink:0; transition:background .15s; }
.send-btn:hover:not(:disabled) { background:#4338ca; }
.send-btn:disabled { opacity:.4; cursor:not-allowed; }
.send-btn svg { width:16px; height:16px; }
.branding { flex-shrink:0; text-align:center; font-size:10px; color:#6b7280; padding:4px 0 6px; }
`;

const SVG_SEND = `<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"/></svg>`;
const SVG_CLOSE = `<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>`;

class NaelaoChat extends HTMLElement {
  private shadow: ShadowRoot;
  private client: WidgetClient | null = null;
  private messages: NaelaoChatMessage[] = [];
  private runStatus: RunStatus = "idle";
  private errorMsg = "";
  private notice = "";
  private isOpen = false;
  private streamingText = "";
  private watcher: ReturnType<typeof setInterval> | null = null;
  // D22.W9: committed rows already in the log, and the single transient tail row.
  private committedCount = 0;
  private tailEl: HTMLElement | null = null;

  // DOM refs set during connectedCallback
  private panel!: HTMLElement;
  private msgList!: HTMLElement;
  private textarea!: HTMLTextAreaElement;
  private sendBtn!: HTMLButtonElement;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    const widgetId = this.getAttribute("widget-id") ?? "";
    if (widgetId) this.client = new WidgetClient(this.getAttribute("api-url") ?? window.location.origin, widgetId, visitorTokenKey(widgetId), undefined, (url) => this.botCheck(url));
    this.render();
  }

  private botCheck(url: string): Promise<string> {
    const frame = document.createElement("iframe");
    frame.title = "Security check";
    frame.style.cssText = "border:0;width:100%;height:80px;flex-shrink:0";
    frame.src = url;
    this.panel.insertBefore(frame, this.msgList);
    return new Promise((resolve, reject) => {
      const done = (token?: string, code?: string) => {
        window.removeEventListener("message", heard);
        clearTimeout(timer);
        frame.remove();
        if (token) resolve(token); else reject(new Error(`The security check did not finish. Try again, or open this page in Chrome or Safari.${code ? ` (code ${code})` : ""}`));
      };
      const heard = (event: MessageEvent) => {
        const data = event.data as { naelaoTurnstile?: unknown; naelaoTurnstileError?: unknown } | null;
        if (event.source !== frame.contentWindow) return;
        if (typeof data?.naelaoTurnstile === "string") done(data.naelaoTurnstile);
        else if (typeof data?.naelaoTurnstileError === "string") done(undefined, data.naelaoTurnstileError.slice(0, 12));
      };
      const timer = setTimeout(() => done(), 120_000);
      window.addEventListener("message", heard);
    });
  }

  disconnectedCallback() {
    this.stopWatching();
  }

  /** While the panel is open, replies that arrive late (or from a person) still show up. */
  private watch() {
    this.stopWatching();
    const look = () => void this.refresh().catch(() => undefined);
    look();
    this.watcher = setInterval(look, 10_000);
  }

  private stopWatching() {
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
  }

  /** True once there is nothing more to wait for. A dropped connection throws. */
  private async refresh(): Promise<boolean> {
    if (!this.client || (!this.messages.length && !this.client.returning)) return false;
    return this.apply(await this.client.poll(this.shownIds()));
  }

  private shownIds(): Set<string> {
    return new Set(this.messages.map((m) => m.id));
  }

  private apply({ added, replied, held }: Update): boolean {
    if (added.length) this.messages.push(...added);
    if (added.length || held) {
      this.errorMsg = "";
      this.notice = held && !replied ? "A person will reply to you here." : "";
      this.renderMessages();
    }
    return replied || held;
  }

  private render() {
    this.shadow.innerHTML = `<style>${WIDGET_CSS}</style>
<button class="widget-btn" aria-label="Open chat">${SVG_BOT}</button>
<div class="panel" hidden>
  <div class="header">
    <div class="header-icon">${SVG_BOT}</div>
    <div class="header-title">Chat</div>
    <button class="close-btn" aria-label="Close chat">${SVG_CLOSE}</button>
  </div>
  <div class="messages" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation"></div>
  <div class="input-area">
    <textarea rows="1" dir="auto" placeholder="Type a message…" aria-label="Message"></textarea>
    <button class="send-btn" disabled aria-label="Send">${SVG_SEND}</button>
  </div>
  <div class="branding">Powered by Naelao</div>
</div>`;

    this.panel = this.shadow.querySelector(".panel") as HTMLElement;
    this.msgList = this.shadow.querySelector(".messages") as HTMLElement;
    this.committedCount = 0;
    this.tailEl = null;
    this.panel.dir = widgetDir(document.documentElement.dir);
    this.textarea = this.shadow.querySelector("textarea") as HTMLTextAreaElement;
    this.sendBtn = this.shadow.querySelector(".send-btn") as HTMLButtonElement;

    this.shadow.querySelector(".widget-btn")!.addEventListener("click", () => this.togglePanel());
    this.shadow.querySelector(".close-btn")!.addEventListener("click", () => this.closePanel());
    // Focus stays inside the open panel (Tab / Shift+Tab wrap), and Escape closes it and returns focus to the launcher.
    this.panel.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.closePanel();
        (this.shadow.querySelector(".widget-btn") as HTMLElement | null)?.focus();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(this.panel.querySelectorAll<HTMLElement>("button, textarea")).filter((el) => !(el as HTMLButtonElement).disabled);
      const next = nextFocusIndex(items.indexOf(this.shadow.activeElement as HTMLElement), items.length, e.shiftKey);
      if (next >= 0) {
        e.preventDefault();
        items[next]!.focus();
      }
    });
    this.sendBtn.addEventListener("click", () => void this.send());
    this.textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void this.send(); }
    });
    this.textarea.addEventListener("input", () => {
      this.textarea.style.height = "auto";
      this.textarea.style.height = Math.min(this.textarea.scrollHeight, 100) + "px";
      this.sendBtn.disabled = !this.textarea.value.trim() || this.runStatus !== "idle";
    });

    this.renderMessages();
  }

  private togglePanel() {
    if (this.isOpen) this.closePanel(); else this.openPanel();
  }

  private openPanel() {
    this.isOpen = true;
    this.panel.removeAttribute("hidden");
    this.textarea.focus();
    this.watch();
  }

  private closePanel() {
    this.isOpen = false;
    this.panel.setAttribute("hidden", "");
    this.stopWatching();
  }

  private renderMessages() {
    if (!this.msgList) return;
    if (this.messages.length === 0 && this.runStatus === "idle" && !this.notice) {
      this.msgList.innerHTML = renderEmptyHtml();
      this.committedCount = 0;
      this.tailEl = null;
      return;
    }

    // Incremental update: rebuild only after the empty placeholder or a shrink, otherwise append new committed rows
    // and swap the single tail row.
    if (this.msgList.querySelector(".empty") || this.committedCount > this.messages.length) {
      this.msgList.innerHTML = "";
      this.committedCount = 0;
      this.tailEl = null;
    }
    const fresh = this.messages.slice(this.committedCount);
    if (fresh.length > 0) {
      this.tailEl?.remove();
      this.tailEl = null;
      this.msgList.insertAdjacentHTML("beforeend", fresh.map(renderRowHtml).join(""));
      this.committedCount = this.messages.length;
    }

    this.tailEl?.remove();
    this.tailEl = null;
    const tailHtml = renderTailHtml({ runStatus: this.runStatus, streamingText: this.streamingText, errorMsg: this.errorMsg, notice: this.notice });
    if (tailHtml) {
      const holder = document.createElement("div");
      holder.className = "tail";
      holder.setAttribute("aria-live", "off");
      holder.innerHTML = tailHtml;
      this.msgList.appendChild(holder);
      this.tailEl = holder;
    }
    this.msgList.scrollTop = this.msgList.scrollHeight;
  }

  private async send() {
    const content = this.textarea.value.trim();
    if (!content || this.runStatus !== "idle") return;

    this.errorMsg = "";
    this.textarea.value = "";
    this.textarea.style.height = "auto";
    this.sendBtn.disabled = true;

    const id = randomId("m_", globalThis.crypto);
    this.messages.push({ id, role: "user", content });
    this.runStatus = "loading";
    this.renderMessages();

    try {
      if (!this.client) throw new Error("This chat is not set up yet.");
      await this.client.send(id, content);
      const deadline = Date.now() + 90_000;
      let answered = false, dropped = 0;
      while (!answered && Date.now() < deadline) {
        if (dropped) await sleep(reconnectDelayMs(dropped));
        // Replies stream in while we wait. The background refresh may be the one that fetched the reply, so look
        // at the log as well.
        try {
          await this.client.stream(this.shownIds(), (update) => {
            answered = this.apply(update) || repliedAfter(this.messages, id);
            return answered;
          }, AbortSignal.timeout(Math.max(1, deadline - Date.now())));
          dropped = 0;
        } catch {
          dropped += 1;
          try { answered = await this.refresh(); } catch { /* try again */ }
        }
        answered ||= repliedAfter(this.messages, id);
      }
      if (!answered) this.errorMsg = "No reply yet. It will appear here when it arrives.";
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : "Something went wrong.";
    }
    this.runStatus = "idle";
    this.renderMessages();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

if (!customElements.get("naelao-chat")) {
  customElements.define("naelao-chat", NaelaoChat);
}
