// Today's live-answer spend and call count (no visitor details).
export async function onRequestGet({ env }) {
  return env.CHAT.fetch("https://chat/stats");
}
