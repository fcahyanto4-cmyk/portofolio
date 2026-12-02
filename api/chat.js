// /api/chat — web chat with the same agent as Telegram.
//   POST { session, text }  -> AI reply
//   GET  ?session=...       -> this session's messages (picks up admin replies)
import { db, upsertContact, addMessage, recentMessages } from './_lib/db.js';
import { runAgent, budgetLeft } from './_lib/agent.js';
import { limitReason } from './_lib/owner.js';
import { sendJson, readJson, queryOf } from './_lib/http.js';

const SESSION_RE = /^[a-f0-9-]{36}$/i;

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const session = queryOf(req).get('session') || '';
      if (!SESSION_RE.test(session)) return sendJson(res, 400, { ok: false, error: 'Sesi tidak valid.' });
      const rows = await db()`SELECT id FROM contacts WHERE channel = 'web' AND external_id = ${session}`;
      if (!rows.length) return sendJson(res, 200, { ok: true, messages: [] });
      const msgs = await recentMessages(rows[0].id, 40);
      return sendJson(res, 200, { ok: true, messages: msgs.map((m) => ({ role: m.role, text: m.text, at: m.created_at })) });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false });

    const body = await readJson(req);
    const session = String(body.session || '');
    const text = String(body.text || '').trim();
    if (!SESSION_RE.test(session)) return sendJson(res, 400, { ok: false, error: 'Sesi tidak valid.' });
    if (!process.env.ANTHROPIC_API_KEY && !process.env.LLM_API_KEY) return sendJson(res, 503, { ok: false, error: 'Bot belum diaktifkan di server.' });

    const contact = await upsertContact('web', session, null);
    const blocked = await limitReason(contact.id, text);
    if (blocked) return sendJson(res, 429, { ok: false, error: blocked });
    if ((await budgetLeft()) <= 0) return sendJson(res, 503, { ok: false, error: 'Batas demo harian tercapai. Coba lagi besok ya Kak.' });

    const out = await runAgent(contact, text);
    await addMessage(contact.id, 'user', text);
    await addMessage(contact.id, 'assistant', out.reply, out.ms);
    return sendJson(res, 200, { ok: true, reply: out.reply, actions: out.actions, ms: out.ms });
  } catch (err) {
    console.error('chat error', err);
    return sendJson(res, 500, { ok: false, error: 'Sistem sedang gangguan. Coba lagi sebentar.' });
  }
}
