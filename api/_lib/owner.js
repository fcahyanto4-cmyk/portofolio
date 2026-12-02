// Owner (human admin) actions, shared by the dashboard API and Telegram owner commands,
// plus per-customer limits for the public demo.
import { timingSafeEqual } from 'node:crypto';
import { db, getContact, addMessage, logEvent } from './db.js';
import { sendText } from './telegram.js';

export const LIMITS = { perDay: 40, minGapMs: 1500, maxChars: 1200 };

export function passcodeOk(given) {
  const expected = process.env.ADMINPILOT_PASSCODE || '';
  if (!expected || typeof given !== 'string') return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Returns a reason string when this customer should not get an AI reply right now.
export async function limitReason(contactId, text) {
  if (!text || !text.trim()) return 'Pesan kosong.';
  if (text.length > LIMITS.maxChars) return `Pesan terlalu panjang (maks. ${LIMITS.maxChars} karakter).`;
  const rows = await db()`
    SELECT COUNT(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS today,
           MAX(created_at) AS last
    FROM messages WHERE contact_id = ${contactId} AND role = 'user'`;
  const r = rows[0] || {};
  if ((r.today || 0) >= LIMITS.perDay) return 'Batas demo 40 pesan per hari tercapai. Coba lagi besok ya Kak.';
  if (r.last && Date.now() - new Date(r.last).getTime() < LIMITS.minGapMs) return 'Pelan-pelan ya Kak, satu pesan dulu. 🙏';
  return null;
}

// Send a message to a contact on their own channel and store it.
export async function deliver(contact, text, role = 'assistant') {
  await addMessage(contact.id, role, text);
  if (contact.channel === 'telegram') await sendText(contact.external_id, text);
  // Web chat contacts receive it on their next poll of /api/chat.
}

export async function decideApproval(id, approve, note) {
  const rows = await db()`
    UPDATE approvals SET status = ${approve ? 'disetujui' : 'ditolak'}, note = ${note || null}, decided_at = now()
    WHERE id = ${id} AND status = 'menunggu' RETURNING *`;
  if (!rows.length) return { ok: false, error: `Permintaan #${id} tidak ditemukan atau sudah diputuskan.` };
  const a = rows[0];
  const contact = await getContact(a.contact_id);
  const label = { refund: 'pengembalian dana', diskon: 'diskon', pindah_jadwal: 'pindah jadwal', lainnya: 'permintaan' }[a.kind] || 'permintaan';
  const msg = approve
    ? `Kabar baik Kak 🙌 Permintaan ${label} Kakak (#${a.id}) sudah DISETUJUI admin.${note ? ' Catatan: ' + note : ''}${a.kind === 'refund' ? ' (Demo: tidak ada uang sungguhan yang dikirim.)' : ''}`
    : `Mohon maaf Kak, permintaan ${label} Kakak (#${a.id}) belum bisa kami setujui.${note ? ' Alasan: ' + note : ''} Kalau ada pertanyaan, balas pesan ini ya.`;
  if (contact) await deliver(contact, msg, 'admin');
  await logEvent(a.contact_id, 'persetujuan', `Permintaan #${a.id} ${approve ? 'disetujui' : 'ditolak'} pemilik`);
  return { ok: true };
}

export async function adminReply(contactId, text) {
  const contact = await getContact(contactId);
  if (!contact) return { ok: false, error: `Kontak #${contactId} tidak ditemukan.` };
  await deliver(contact, text, 'admin');
  await db()`UPDATE contacts SET handoff = FALSE WHERE id = ${contactId}`;
  await logEvent(contactId, 'handoff', 'Admin manusia membalas langsung');
  return { ok: true };
}

export async function resolveTicket(id) {
  const rows = await db()`UPDATE tickets SET status = 'selesai' WHERE id = ${id} AND status = 'terbuka' RETURNING contact_id`;
  if (!rows.length) return { ok: false, error: `Tiket #${id} tidak ditemukan atau sudah selesai.` };
  await logEvent(rows[0].contact_id, 'tiket', `Tiket #${id} ditandai selesai`);
  return { ok: true };
}

export async function dailySummary() {
  const sql = db();
  const [c] = await sql`
    SELECT
      (SELECT COUNT(*) FROM contacts WHERE created_at > now() - interval '1 day')::int AS kontak_baru,
      (SELECT COUNT(*) FROM messages WHERE role = 'user' AND created_at > now() - interval '1 day')::int AS pesan_masuk,
      (SELECT COUNT(*) FROM bookings WHERE created_at > now() - interval '1 day' AND status = 'terkonfirmasi')::int AS booking_baru,
      (SELECT COUNT(*) FROM tickets WHERE status = 'terbuka')::int AS tiket_terbuka,
      (SELECT COUNT(*) FROM approvals WHERE status = 'menunggu')::int AS persetujuan_menunggu,
      (SELECT COALESCE(ROUND(AVG(latency_ms)), 0) FROM messages WHERE role = 'assistant' AND latency_ms IS NOT NULL AND created_at > now() - interval '1 day')::int AS respons_ms`;
  return c;
}
