// GET /api/cron — daily autonomous job (09.00 WIB), called by Vercel Cron.
// H-1 reminders, personalised follow-ups for leads, owner's daily report, housekeeping.
import { db, getContact, recentMessages, logEvent } from './_lib/db.js';
import { writeFollowup, budgetLeft } from './_lib/agent.js';
import { deliver, dailySummary } from './_lib/owner.js';
import { notifyOwner } from './_lib/telegram.js';
import { SESSIONS, prettyDate } from './_lib/business.js';
import { sendJson } from './_lib/http.js';

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return sendJson(res, 401, { ok: false });

  const sql = db();
  const report = { pengingat: 0, followup: 0, errors: 0 };

  // 1) H-1 reminders for tomorrow's sessions
  const due = await sql`
    SELECT b.id, b.code, b.session_key, b.session_date::text AS date, b.people, b.contact_id
    FROM bookings b JOIN contacts c ON c.id = b.contact_id
    WHERE b.status = 'terkonfirmasi' AND b.reminded = FALSE
      AND b.session_date = ((now() AT TIME ZONE 'Asia/Jakarta')::date + 1)`;
  for (const b of due) {
    try {
      const contact = await getContact(b.contact_id);
      const s = SESSIONS.find((x) => x.key === b.session_key) || { label: b.session_key, time: '' };
      await deliver(contact, `Halo Kak ${contact.name ? contact.name.split(' ')[0] : ''} 👋 Mengingatkan besok (${prettyDate(b.date)}) Kakak terdaftar di sesi ${s.label} jam ${s.time} untuk ${b.people} orang (kode ${b.code}). Datang 15 menit sebelum mulai ya. Kalau berhalangan, balas pesan ini supaya slotnya bisa diberikan ke pemain lain. ⚽`);
      await sql`UPDATE bookings SET reminded = TRUE WHERE id = ${b.id}`;
      await logEvent(b.contact_id, 'pengingat', `Pengingat H-1 terkirim untuk ${b.code}`);
      report.pengingat++;
    } catch (e) { report.errors++; console.error('reminder', e); }
  }

  // 2) Follow-ups for leads who asked but have not booked (max 2 per lead, 10 per run)
  const leads = await sql`
    SELECT c.* FROM contacts c
    WHERE c.channel = 'telegram' AND c.status IN ('baru', 'tertarik') AND c.opted_out = FALSE AND c.handoff = FALSE
      AND c.followups < 2 AND c.next_followup_at IS NOT NULL AND c.next_followup_at <= now()
      AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.contact_id = c.id AND b.status = 'terkonfirmasi' AND b.session_date >= (now() AT TIME ZONE 'Asia/Jakarta')::date)
    ORDER BY c.next_followup_at LIMIT 10`;
  for (const c of leads) {
    if ((await budgetLeft()) <= 0) break;
    try {
      const text = await writeFollowup(c, await recentMessages(c.id, 8), 'lead');
      if (!text) continue;
      await deliver(c, text);
      await sql`UPDATE contacts SET followups = followups + 1, next_followup_at = CASE WHEN followups + 1 >= 2 THEN NULL ELSE now() + interval '2 days' END WHERE id = ${c.id}`;
      await logEvent(c.id, 'followup', `Follow-up otomatis ke-${c.followups + 1} terkirim`);
      report.followup++;
    } catch (e) { report.errors++; console.error('followup', e); }
  }

  // 3) Owner daily report
  const s = await dailySummary();
  await notifyOwner(`☀️ Laporan harian AdminPilot\nKontak baru 24 jam: ${s.kontak_baru}\nPesan masuk: ${s.pesan_masuk}\nBooking baru: ${s.booking_baru}\nTiket terbuka: ${s.tiket_terbuka}\nMenunggu persetujuan: ${s.persetujuan_menunggu}\nOtomatis pagi ini: ${report.pengingat} pengingat, ${report.followup} follow-up`);
  await logEvent(null, 'laporan', `Laporan harian terkirim ke pemilik (${report.pengingat} pengingat, ${report.followup} follow-up)`);

  // 4) Housekeeping
  await sql`DELETE FROM telegram_updates WHERE created_at < now() - interval '7 days'`;

  return sendJson(res, 200, { ok: true, ...report });
}
