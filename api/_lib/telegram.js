// Minimal Telegram Bot API client (plain HTTPS calls, token from TELEGRAM_BOT_TOKEN).
const API = () => `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}`;

export async function tg(method, payload) {
  if (!process.env.TELEGRAM_BOT_TOKEN) return { ok: false, description: 'TELEGRAM_BOT_TOKEN belum diset' };
  const res = await fetch(`${API()}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return res.json().catch(() => ({ ok: false }));
}

export async function sendText(chatId, text) {
  // Telegram limit is 4096 characters per message.
  const chunks = [];
  for (let i = 0; i < text.length; i += 3900) chunks.push(text.slice(i, i + 3900));
  let last = null;
  for (const c of chunks) last = await tg('sendMessage', { chat_id: chatId, text: c, disable_web_page_preview: true });
  return last;
}

export async function typing(chatId) {
  return tg('sendChatAction', { chat_id: chatId, action: 'typing' });
}

export async function notifyOwner(text) {
  const owner = process.env.OWNER_TELEGRAM_ID;
  if (!owner) return null;
  return sendText(owner, text);
}
