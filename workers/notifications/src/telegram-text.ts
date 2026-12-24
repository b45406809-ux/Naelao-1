/**
 * A model writes markdown; Telegram shows it as raw stars and backticks. Bold, italics, quotes, code and links become
 * Telegram's HTML. A message with none of these is sent as it is.
 */
const ITALIC = /(?<![\w*])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![\w*])/;

export function telegramText(message: string): { text: string; parse_mode?: "HTML" } {
  if (!/\*\*[^*\n]+\*\*|`[^`]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|^>/m.test(message)) return { text: message };
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  // Code is set aside first so nothing inside it is read as markdown.
  const code: string[] = [];
  const keep = (html: string) => `\u0000${code.push(html) - 1}\u0000`;
  const text = escape(message.replaceAll("\u0000", ""))
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, (_all, body: string) => keep(`<pre>${body}</pre>`))
    .replace(/`([^`\n]+)`/g, (_all, body: string) => keep(`<code>${body}</code>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_all, label: string, url: string) => keep(`<a href="${url}">${label}</a>`))
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/^#{1,6} +(.+)$/gm, "<b>$1</b>")
    .replace(new RegExp(ITALIC.source, "g"), "<i>$1</i>")
    .replace(/^&gt;.*(?:\n&gt;.*)*/gm, (quote) => `<blockquote>${quote.replace(/^&gt; ?/gm, "")}</blockquote>`)
    .replace(/\u0000(\d+)\u0000/g, (_all, index: string) => code[Number(index)]!);
  return { text, parse_mode: "HTML" };
}
