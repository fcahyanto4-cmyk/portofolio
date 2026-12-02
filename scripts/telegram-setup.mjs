// Points the Telegram bot at the deployed webhook and sets its commands/description.
// Usage: node --env-file=.env.local scripts/telegram-setup.mjs https://<your-domain>
// Needs TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in the environment (never printed).
import { tg } from '../api/_lib/telegram.js';

const base = (process.argv[2] || '').replace(/\/$/, '');
if (!/^https:\/\//.test(base)) { console.error('Berikan URL https situs, contoh: https://portofolio.vercel.app'); process.exit(1); }
if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_WEBHOOK_SECRET) { console.error('TELEGRAM_BOT_TOKEN / TELEGRAM_WEBHOOK_SECRET belum ada di environment.'); process.exit(1); }

const me = await tg('getMe', {});
if (!me.ok) { console.error('Token bot tidak valid:', me.description); process.exit(1); }
console.log(`Bot: @${me.result.username}`);

const hook = await tg('setWebhook', {
  url: `${base}/api/telegram`,
  secret_token: process.env.TELEGRAM_WEBHOOK_SECRET,
  allowed_updates: ['message'],
  drop_pending_updates: true
});
console.log('Webhook:', hook.ok ? 'terpasang' : hook.description);

await tg('setMyCommands', { commands: [
  { command: 'start', description: 'Mulai & lihat apa yang bisa dibantu' }
] });
await tg('setMyDescription', { description: 'Admin AI Yuk Main Bola (demo portofolio Fajar Sidiq Cahyanto). Cek jadwal, booking mabar minisoccer, dan sampaikan keluhan. Dibangun dengan Claude.' });
await tg('setMyShortDescription', { short_description: 'Admin AI demo: jadwal, booking & keluhan mabar minisoccer.' });

const info = await tg('getWebhookInfo', {});
console.log('Status webhook:', info.result?.url ? 'aktif' : 'tidak aktif', info.result?.last_error_message ? `(error terakhir: ${info.result.last_error_message})` : '');
console.log(`\nSet TELEGRAM_BOT_USERNAME=${me.result.username} di Vercel agar tombol "Chat di Telegram" muncul.`);
