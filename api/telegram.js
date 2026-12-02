// POST /api/telegram — Telegram webhook. Customers chat with the bot; the owner can also
// approve requests and reply as a human with slash commands.
import { timingSafeEqual } from 'node:crypto';
import { db, upsertContact, addMessage, logEvent } from './_lib/db.js';
import { runAgent, budgetLeft } from './_lib/agent.js';
import { sendText, typing } from './_lib/telegram.js';
import { limitReason, decideApproval, adminReply, resolveTicket, dailySummary } from './_lib/owner.js';
import { sendJson, readJson } from './_lib/http.js';

const WELCOME = `Halo Kak! 👋 Saya AdminPilot, admin AI Yuk Main Bola, komunitas mabar minisoccer di Jakarta.

Saya bisa bantu:
• cek jadwal & sisa slot
• booking atau batalkan sesi
• jawab pertanyaan (biaya, lokasi, pemula)
• terima keluhan & teruskan ke admin

Coba tulis misalnya: "Sabtu ini masih ada slot buat 2 orang?"

(Ini bisnis demo untuk portofolio Fajar Sidiq Cahyanto. Pembayaran disimulasikan, tidak ada uang sungguhan.)`;

function secretOk(req) {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET || '';
  const given = String(req.headers['x-telegram-bot-api-secret-token'] || '');
  if (!expected) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function ownerCommand(chatId, text) {
  const [cmd, a1, ...rest] = text.trim().split(/\s+/);
  const id = Number(a1);
  const tail = rest.join(' ');
  if (cmd === '/setuju' || cmd === '/tolak') {
    if (!id) return sendText(chatId, `Format: ${cmd} <nomor> [catatan]`);
    const r = await decideApproval(id, cmd === '/setuju', tail);
    return sendText(chatId, r.ok ? `✅ Permintaan #${id} ${cmd === '/setuju' ? 'disetujui' : 'ditolak'}, pelanggan sudah diberi tahu.` : r.error);
  }
  if (cmd === '/balas') {
    if (!id || !tail) return sendText(chatId, 'Format: /balas <nomor kontak> <pesan>');
    const r = await adminReply(id, tail);
    return sendText(chatId, r.ok ? '✅ Terkirim ke pelanggan.' : r.error);
  }
  if (cmd === '/selesai') {
    if (!id) return sendText(chatId, 'Format: /selesai <nomor tiket>');
    const r = await resolveTicket(id);
    return sendText(chatId, r.ok ? `✅ Tiket #${id} selesai.` : r.error);
  }
  if (cmd === '/laporan') {
    const s = await dailySummary();
    return sendText(chatId, `📊 24 jam terakhir\nKontak baru: ${s.kontak_baru}\nPesan masuk: ${s.pesan_masuk}\nBooking baru: ${s.booking_baru}\nTiket terbuka: ${s.tiket_terbuka}\nMenunggu persetujuan: ${s.persetujuan_menunggu}\nRata-rata respons AI: ${(s.respons_ms / 1000).toFixed(1)} dtk`);
  }
  return sendText(chatId, 'Perintah pemilik: /laporan, /setuju <no> [catatan], /tolak <no> [alasan], /balas <kontak> <pesan>, /selesai <tiket>. Pesan biasa akan diperlakukan seperti pelanggan (untuk mencoba bot).');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false });
  if (!secretOk(req)) return sendJson(res, 401, { ok: false });

  let update;
  try { update = await readJson(req, 100000); } catch { return sendJson(res, 200, { ok: true }); }

  // Telegram retries on timeouts: handle each update once.
  const fresh = await db()`INSERT INTO telegram_updates (update_id) VALUES (${update.update_id}) ON CONFLICT DO NOTHING RETURNING update_id`;
  if (!fresh.length) return sendJson(res, 200, { ok: true, duplicate: true });

  const msg = update.message;
  if (!msg || msg.chat?.type !== 'private') return sendJson(res, 200, { ok: true });
  const chatId = String(msg.chat.id);
  const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ');

  try {
    if (!msg.text) { await sendText(chatId, 'Maaf Kak, saat ini saya baru bisa membaca pesan teks. 🙏'); return sendJson(res, 200, { ok: true }); }
    const text = msg.text.trim();

    if (process.env.OWNER_TELEGRAM_ID && chatId === String(process.env.OWNER_TELEGRAM_ID) && /^\/(setuju|tolak|balas|selesai|laporan|pemilik)\b/.test(text)) {
      await ownerCommand(chatId, text);
      return sendJson(res, 200, { ok: true });
    }

    const contact = await upsertContact('telegram', chatId, name);
    if (text === '/start') {
      await addMessage(contact.id, 'assistant', WELCOME);
      await sendText(chatId, WELCOME);
      if (contact.created_at && Date.now() - new Date(contact.created_at).getTime() < 60000) await logEvent(contact.id, 'lead', 'Pelanggan baru memulai chat di Telegram');
      return sendJson(res, 200, { ok: true });
    }
    if (/^stop$/i.test(text)) {
      await db()`UPDATE contacts SET opted_out = TRUE, status = 'berhenti', next_followup_at = NULL WHERE id = ${contact.id}`;
      await addMessage(contact.id, 'user', text);
      const bye = 'Siap Kak, kami tidak akan mengirim follow-up lagi. Kalau mau main, chat saja kapan pun. 🙏';
      await addMessage(contact.id, 'assistant', bye);
      await sendText(chatId, bye);
      return sendJson(res, 200, { ok: true });
    }

    const blocked = await limitReason(contact.id, text);
    if (blocked) { await sendText(chatId, blocked); return sendJson(res, 200, { ok: true }); }
    if ((await budgetLeft()) <= 0) {
      await addMessage(contact.id, 'user', text);
      await sendText(chatId, 'Admin AI sedang istirahat karena batas demo harian sudah tercapai. Pesan Kakak sudah tercatat dan admin manusia akan membalas. 🙏');
      return sendJson(res, 200, { ok: true });
    }

    await typing(chatId);
    const out = await runAgent(contact, text);
    await addMessage(contact.id, 'user', text);
    await addMessage(contact.id, 'assistant', out.reply, out.ms);
    await sendText(chatId, out.reply);
  } catch (err) {
    console.error('telegram handler error', err);
    await sendText(chatId, 'Maaf Kak, sistem sedang gangguan sebentar. Coba kirim ulang pesannya ya. 🙏').catch(() => {});
  }
  return sendJson(res, 200, { ok: true });
}
