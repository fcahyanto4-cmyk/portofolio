// POST /api/setup { passcode } — one-time (repeatable) system initialisation, run on the
// server so secrets never leave Vercel: creates the tables and points the Telegram bot
// webhook at this deployment.
import { migrate } from './_lib/db.js';
import { tg } from './_lib/telegram.js';
import { passcodeOk } from './_lib/owner.js';
import { sendJson, readJson } from './_lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false });
  let body;
  try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false }); }
  if (!passcodeOk(String(body.passcode || ''))) return sendJson(res, 401, { ok: false, error: 'Passcode salah.' });

  const steps = [];
  try { await migrate(); steps.push('Tabel database siap'); }
  catch (e) { return sendJson(res, 500, { ok: false, error: 'Database: ' + e.message, steps }); }

  if (!process.env.TELEGRAM_BOT_TOKEN) {
    steps.push('TELEGRAM_BOT_TOKEN belum diset, Telegram dilewati');
    return sendJson(res, 200, { ok: true, steps });
  }
  const me = await tg('getMe', {});
  if (!me.ok) return sendJson(res, 200, { ok: false, error: 'Token bot Telegram tidak valid.', steps });
  steps.push(`Bot: @${me.result.username}`);

  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const url = `https://${host}/api/telegram`;
  const hook = await tg('setWebhook', { url, secret_token: process.env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ['message'], drop_pending_updates: true });
  steps.push(hook.ok ? `Webhook terpasang ke ${url}` : `Webhook gagal: ${hook.description}`);
  await tg('setMyCommands', { commands: [{ command: 'start', description: 'Mulai & lihat apa yang bisa dibantu' }] });
  await tg('setMyDescription', { description: 'Admin AI Yuk Main Bola (demo portofolio Fajar Sidiq Cahyanto). Cek jadwal, booking mabar minisoccer, dan sampaikan keluhan. Dibangun dengan Claude.' });
  await tg('setMyShortDescription', { short_description: 'Admin AI demo: jadwal, booking & keluhan mabar minisoccer.' });
  steps.push('Deskripsi & perintah bot diperbarui');
  if (!process.env.TELEGRAM_BOT_USERNAME) steps.push(`Tambahkan TELEGRAM_BOT_USERNAME=${me.result.username} di Vercel agar tombol Telegram muncul`);
  return sendJson(res, 200, { ok: hook.ok, steps, bot: me.result.username });
}
