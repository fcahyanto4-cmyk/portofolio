// POST /api/admin — owner actions from the dashboard (passcode required).
//   { passcode, action: 'approve'|'reject', id, note }
//   { passcode, action: 'reply', contactId, text }
//   { passcode, action: 'resolve', id }
import { decideApproval, adminReply, resolveTicket, passcodeOk } from './_lib/owner.js';
import { sendJson, readJson } from './_lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false });
  let body;
  try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'Format tidak valid.' }); }
  if (!passcodeOk(String(body.passcode || ''))) return sendJson(res, 401, { ok: false, error: 'Passcode salah.' });
  try {
    if (body.action === 'approve' || body.action === 'reject') return sendJson(res, 200, await decideApproval(Number(body.id), body.action === 'approve', String(body.note || '').slice(0, 300)));
    if (body.action === 'reply') {
      const text = String(body.text || '').trim().slice(0, 1500);
      if (!text) return sendJson(res, 400, { ok: false, error: 'Pesan kosong.' });
      return sendJson(res, 200, await adminReply(Number(body.contactId), text));
    }
    if (body.action === 'resolve') return sendJson(res, 200, await resolveTicket(Number(body.id)));
    return sendJson(res, 400, { ok: false, error: 'Aksi tidak dikenal.' });
  } catch (err) {
    console.error('admin error', err);
    return sendJson(res, 500, { ok: false, error: 'Gagal memproses.' });
  }
}
