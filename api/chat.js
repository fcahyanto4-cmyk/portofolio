// /api/chat — web chat with the AdminPilot agent.
//   POST { session, text }                          -> AI reply
//   POST { session, action: 'settings', followup_minutes: 0|5|10 }
//   GET  ?session=...&check=1                       -> messages + silence follow-up when due
//
// Silence follow-up: when the customer has not answered the AI's last reply for N minutes
// (setting per conversation, 5 by default, 0 = off), the server writes one contextual
// follow-up. One follow-up per silence; an atomic update prevents duplicates.
import { db, upsertContact, addMessage, logEvent } from './_lib/db.js';
import { runAgent, budgetLeft, writeFollowup } from './_lib/agent.js';
import { limitReason } from './_lib/owner.js';
import { sendJson, readJson, queryOf } from './_lib/http.js';

const SESSION_RE = /^[a-f0-9-]{36}$/i;
const ALLOWED_MINUTES = [0, 5, 10];

async function findContact(session) {
  const rows = await db()`SELECT * FROM contacts WHERE channel = 'web' AND external_id = ${session}`;
  return rows[0] || null;
}

async function conversationState(contact) {
  const sql = db();
  const [s] = await sql`
    SELECT
      (SELECT MAX(created_at) FROM messages WHERE contact_id = ${contact.id} AND role = 'user') AS last_user_at,
      (SELECT row_to_json(m) FROM (SELECT role, auto, created_at FROM messages WHERE contact_id = ${contact.id} ORDER BY id DESC LIMIT 1) m) AS last_msg`;
  const minutes = contact.followup_minutes;
  const last = s.last_msg;
  const lastUser = s.last_user_at ? new Date(s.last_user_at) : null;
  const alreadyNudged = contact.last_auto_followup_at && lastUser && new Date(contact.last_auto_followup_at) >= lastUser;
  const waiting = minutes > 0 && lastUser && last && last.role === 'assistant' && !last.auto && !alreadyNudged && !contact.opted_out;
  const dueAt = waiting ? new Date(new Date(last.created_at).getTime() + minutes * 60000) : null;
  return { lastUser, dueAt };
}

async function maybeFollowUp(contact) {
  const { lastUser, dueAt } = await conversationState(contact);
  if (!dueAt || dueAt.getTime() > Date.now()) return { sent: false, dueAt };
  if ((await budgetLeft()) <= 0) return { sent: false, dueAt: null };
  // Claim this silence atomically so concurrent polls cannot send twice.
  const claimed = await db()`
    UPDATE contacts SET last_auto_followup_at = now()
    WHERE id = ${contact.id} AND (last_auto_followup_at IS NULL OR last_auto_followup_at < ${lastUser.toISOString()})
    RETURNING id`;
  if (!claimed.length) return { sent: false, dueAt: null };
  const history = (await db()`SELECT role, text FROM messages WHERE contact_id = ${contact.id} ORDER BY id DESC LIMIT 8`).reverse();
  const text = await writeFollowup(contact, history, 'diam', contact.followup_minutes);
  if (!text) return { sent: false, dueAt: null };
  await db()`INSERT INTO messages (contact_id, role, text, auto) VALUES (${contact.id}, 'assistant', ${text}, TRUE)`;
  await logEvent(contact.id, 'followup', `Follow-up otomatis setelah ${contact.followup_minutes} menit tanpa balasan`);
  return { sent: true, dueAt: null };
}

async function messagesOf(contactId) {
  const rows = await db()`SELECT role, text, auto, created_at FROM messages WHERE contact_id = ${contactId} ORDER BY id DESC LIMIT 40`;
  return rows.reverse().map((m) => ({ role: m.role, text: m.text, auto: m.auto, at: m.created_at }));
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const q = queryOf(req);
      const session = q.get('session') || '';
      if (!SESSION_RE.test(session)) return sendJson(res, 400, { ok: false, error: 'Sesi tidak valid.' });
      const contact = await findContact(session);
      if (!contact) return sendJson(res, 200, { ok: true, messages: [], followup_minutes: 5, followup_due_at: null });
      let dueAt = null;
      if (q.get('check') === '1') ({ dueAt } = await maybeFollowUp(contact));
      else ({ dueAt } = await conversationState(contact));
      return sendJson(res, 200, { ok: true, messages: await messagesOf(contact.id), followup_minutes: contact.followup_minutes, followup_due_at: dueAt ? dueAt.toISOString() : null });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false });

    const body = await readJson(req);
    const session = String(body.session || '');
    if (!SESSION_RE.test(session)) return sendJson(res, 400, { ok: false, error: 'Sesi tidak valid.' });

    if (body.action === 'settings') {
      const minutes = Number(body.followup_minutes);
      if (!ALLOWED_MINUTES.includes(minutes)) return sendJson(res, 400, { ok: false, error: 'Pilihan tidak valid.' });
      const contact = await upsertContact('web', session, null);
      await db()`UPDATE contacts SET followup_minutes = ${minutes} WHERE id = ${contact.id}`;
      const fresh = (await db()`SELECT * FROM contacts WHERE id = ${contact.id}`)[0];
      const { dueAt } = await conversationState(fresh);
      return sendJson(res, 200, { ok: true, followup_minutes: minutes, followup_due_at: dueAt ? dueAt.toISOString() : null });
    }

    const text = String(body.text || '').trim();
    if (!process.env.ANTHROPIC_API_KEY && !process.env.LLM_API_KEY) return sendJson(res, 503, { ok: false, error: 'Bot belum diaktifkan di server.' });

    const contact = await upsertContact('web', session, null);
    const blocked = await limitReason(contact.id, text);
    if (blocked) return sendJson(res, 429, { ok: false, error: blocked });
    if ((await budgetLeft()) <= 0) return sendJson(res, 503, { ok: false, error: 'Batas demo harian tercapai. Coba lagi besok ya Kak.' });

    const out = await runAgent(contact, text);
    await addMessage(contact.id, 'user', text);
    await addMessage(contact.id, 'assistant', out.reply, out.ms);
    const fresh = (await db()`SELECT * FROM contacts WHERE id = ${contact.id}`)[0];
    const { dueAt } = await conversationState(fresh);
    return sendJson(res, 200, { ok: true, reply: out.reply, actions: out.actions, ms: out.ms, followup_minutes: fresh.followup_minutes, followup_due_at: dueAt ? dueAt.toISOString() : null });
  } catch (err) {
    console.error('chat error', err);
    return sendJson(res, 500, { ok: false, error: 'Sistem sedang gangguan. Coba lagi sebentar.' });
  }
}
