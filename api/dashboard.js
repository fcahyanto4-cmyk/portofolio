// GET /api/dashboard — live numbers for the AdminPilot page.
// Public view: aggregates + activity with masked names, no message text.
// Owner view (header x-passcode): adds pending approvals detail, open tickets and conversations.
import { db, usageToday } from './_lib/db.js';
import { scheduleWithSlots, maskName } from './_lib/business.js';
import { passcodeOk } from './_lib/owner.js';
import { modelLabel } from './_lib/agent.js';
import { tg } from './_lib/telegram.js';
import { sendJson } from './_lib/http.js';

const IDR = 16000;

// Real bot username straight from Telegram (cached per instance), so a mistyped env var can't break the link.
let botUsername = null;
async function getBotUsername() {
  if (botUsername) return botUsername;
  if (process.env.TELEGRAM_BOT_TOKEN) {
    const me = await tg('getMe', {}).catch(() => null);
    if (me && me.ok) return (botUsername = me.result.username);
  }
  return process.env.TELEGRAM_BOT_USERNAME || null;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { ok: false });
  try {
    const sql = db();
    const owner = passcodeOk(String(req.headers['x-passcode'] || ''));
    const [stats] = await sql`
      SELECT
        (SELECT COUNT(*) FROM contacts)::int AS kontak,
        (SELECT COUNT(*) FROM contacts WHERE last_inbound_at > now() - interval '1 day')::int AS aktif_24j,
        (SELECT COUNT(*) FROM messages WHERE role = 'user')::int AS pesan_total,
        (SELECT COUNT(*) FROM bookings WHERE status = 'terkonfirmasi')::int AS booking,
        (SELECT COUNT(*) FROM tickets WHERE status = 'terbuka')::int AS tiket_terbuka,
        (SELECT COUNT(*) FROM approvals WHERE status = 'menunggu')::int AS persetujuan,
        (SELECT COUNT(*) FROM events WHERE kind IN ('followup', 'pengingat'))::int AS otomatis,
        (SELECT COALESCE(ROUND(AVG(latency_ms)), 0) FROM (SELECT latency_ms FROM messages WHERE role = 'assistant' AND latency_ms IS NOT NULL ORDER BY id DESC LIMIT 50) t)::int AS respons_ms`;
    const pipeline = await sql`SELECT status, COUNT(*)::int AS n FROM contacts GROUP BY status`;
    const events = await sql`
      SELECT e.kind, e.detail, e.created_at, c.name, c.channel
      FROM events e LEFT JOIN contacts c ON c.id = e.contact_id
      ORDER BY e.id DESC LIMIT 25`;
    const usage = await usageToday();
    const schedule = await scheduleWithSlots(14);

    const out = {
      ok: true,
      owner,
      bot: await getBotUsername(),
      model: modelLabel(),
      stats,
      pipeline,
      schedule,
      cost_today: { usd: Number(usage.usd || 0), idr: Math.round(Number(usage.usd || 0) * IDR), requests: usage.requests || 0, budget_usd: Number(process.env.DAILY_BUDGET_USD || 3) },
      events: events.map((e) => ({ kind: e.kind, detail: owner ? e.detail : e.detail.replace(/YMB-[A-Z0-9]+/g, 'YMB-•••••'), at: e.created_at, who: owner ? (e.name || 'Pelanggan') : maskName(e.name), channel: e.channel }))
    };

    if (owner) {
      out.approvals = await sql`SELECT a.id, a.kind, a.detail, a.created_at, c.name, c.channel FROM approvals a JOIN contacts c ON c.id = a.contact_id WHERE a.status = 'menunggu' ORDER BY a.id`;
      out.tickets = await sql`SELECT t.id, t.category, t.priority, t.summary, t.created_at, c.name FROM tickets t JOIN contacts c ON c.id = t.contact_id WHERE t.status = 'terbuka' ORDER BY t.id DESC LIMIT 20`;
      const convs = await sql`SELECT id, name, channel, status, handoff, last_inbound_at FROM contacts WHERE last_inbound_at IS NOT NULL ORDER BY last_inbound_at DESC LIMIT 12`;
      for (const c of convs) {
        c.messages = (await sql`SELECT role, text, created_at FROM messages WHERE contact_id = ${c.id} ORDER BY id DESC LIMIT 8`).reverse();
      }
      out.conversations = convs;
    }
    return sendJson(res, 200, out);
  } catch (err) {
    console.error('dashboard error', err);
    return sendJson(res, 500, { ok: false, error: 'Database belum siap.' });
  }
}
