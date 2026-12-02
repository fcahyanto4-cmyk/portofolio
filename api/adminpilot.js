// POST /api/adminpilot  { task, input, passcode }
// Live mode for the AdminPilot portfolio demo. The Claude API key stays on the server
// (ANTHROPIC_API_KEY); visitors need the passcode (ADMINPILOT_PASSCODE) to spend it.

import Anthropic from '@anthropic-ai/sdk';
import { timingSafeEqual } from 'node:crypto';
import { TASKS, validateInput, runTask } from './_lib/adminpilot.js';

let client = null; // created on first use, after the key check

// Best-effort per-instance rate limit: 8 live runs per IP per hour.
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = 8;
const hits = new Map();

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20_000) throw new Error('too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function passcodeOk(given) {
  const expected = process.env.ADMINPILOT_PASSCODE || '';
  if (!expected || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= MAX_PER_WINDOW) { hits.set(ip, list); return true; }
  list.push(now);
  hits.set(ip, list);
  return false;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Gunakan POST.' });

  let body;
  try { body = await readBody(req); } catch { return send(res, 400, { ok: false, error: 'Format permintaan tidak valid.' }); }

  const { task, input, passcode } = body || {};
  if (!TASKS[task]) return send(res, 400, { ok: false, error: 'Tugas tidak dikenal.' });

  const devBypass = req.__adminpilotDev === true; // set only by the local Vite dev middleware
  if (!devBypass) {
    if (!process.env.ADMINPILOT_PASSCODE) return send(res, 503, { ok: false, error: 'Mode live belum diaktifkan.' });
    if (!passcodeOk(passcode)) return send(res, 401, { ok: false, error: 'Passcode salah.' });
  }
  if (!process.env.ANTHROPIC_API_KEY) return send(res, 503, { ok: false, error: 'API key Claude belum dipasang di server.' });

  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  if (!devBypass && rateLimited(ip)) return send(res, 429, { ok: false, error: 'Batas 8 permintaan per jam tercapai. Coba lagi nanti.' });

  const invalid = validateInput(task, input);
  if (invalid) return send(res, 400, { ok: false, error: invalid });

  try {
    client = client || new Anthropic();
    const out = await runTask(client, task, input);
    return send(res, out.ok ? 200 : 422, out);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return send(res, 503, { ok: false, error: 'API key Claude tidak valid.' });
    if (err instanceof Anthropic.RateLimitError) return send(res, 429, { ok: false, error: 'Claude sedang sibuk. Coba lagi sebentar lagi.' });
    if (err instanceof Anthropic.APIError) return send(res, 502, { ok: false, error: 'Layanan Claude sedang bermasalah. Coba lagi.' });
    console.error('adminpilot error', err);
    return send(res, 500, { ok: false, error: 'Terjadi kesalahan di server.' });
  }
}
