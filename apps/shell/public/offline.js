// D22.M6.3: the recently opened chats, read-only, from this device. Text only: nothing stored is parsed as HTML.
(() => {
  let saved;
  try { saved = JSON.parse(localStorage.getItem("naelao_offline_chats")); } catch { return; }
  const root = document.getElementById("chats");
  const add = (parent, tag, text, className) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
  };
  for (const chat of Array.isArray(saved?.chats) ? saved.chats : []) {
    add(root, "h2", String(chat?.title ?? "Chat"));
    for (const message of Array.isArray(chat?.messages) ? chat.messages : []) {
      add(root, "p", message?.role === "user" ? "You" : "Bot", "who");
      add(root, "p", String(message?.text ?? ""), "said");
    }
  }
})();
