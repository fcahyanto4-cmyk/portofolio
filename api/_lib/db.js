// Neon Postgres access (DATABASE_URL is injected by the Vercel Marketplace integration).
import { neon } from '@neondatabase/serverless';

let _sql = null;
export function db() {
  if (!_sql) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL belum diset');
    _sql = neon(process.env.DATABASE_URL);
  }
  return _sql;
}

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS contacts (
    id SERIAL PRIMARY KEY,
    channel TEXT NOT NULL,              -- 'telegram' | 'web'
    external_id TEXT NOT NULL,          -- telegram chat id or web session id
    name TEXT,
    status TEXT NOT NULL DEFAULT 'baru', -- baru | tertarik | booking | member | berhenti
    interest TEXT,
    notes TEXT,
    followups INT NOT NULL DEFAULT 0,
    next_followup_at TIMESTAMPTZ,
    opted_out BOOLEAN NOT NULL DEFAULT FALSE,
    handoff BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_inbound_at TIMESTAMPTZ,
    UNIQUE (channel, external_id)
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id SERIAL PRIMARY KEY,
    contact_id INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    role TEXT NOT NULL,                 -- 'user' | 'assistant' | 'admin'
    text TEXT NOT NULL,
    latency_ms INT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS messages_contact_idx ON messages (contact_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS bookings (
    id SERIAL PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    contact_id INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    session_key TEXT NOT NULL,
    session_date DATE NOT NULL,
    people INT NOT NULL,
    status TEXT NOT NULL DEFAULT 'terkonfirmasi', -- terkonfirmasi | batal
    reminded BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS tickets (
    id SERIAL PRIMARY KEY,
    contact_id INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    summary TEXT NOT NULL,
    priority TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'terbuka', -- terbuka | selesai
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS approvals (
    id SERIAL PRIMARY KEY,
    contact_id INT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                 -- refund | diskon | pindah_jadwal | lainnya
    detail TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'menunggu', -- menunggu | disetujui | ditolak
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id SERIAL PRIMARY KEY,
    contact_id INT REFERENCES contacts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                 -- booking | batal | lead | tiket | persetujuan | handoff | followup | pengingat | laporan
    detail TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS usage_daily (
    day DATE PRIMARY KEY,
    requests INT NOT NULL DEFAULT 0,
    input_tokens BIGINT NOT NULL DEFAULT 0,
    output_tokens BIGINT NOT NULL DEFAULT 0,
    usd NUMERIC(10,5) NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS telegram_updates (
    update_id BIGINT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  // Silence follow-up: minutes of customer silence before the AI nudges (0 = off).
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS followup_minutes INT NOT NULL DEFAULT 5`,
  `ALTER TABLE contacts ADD COLUMN IF NOT EXISTS last_auto_followup_at TIMESTAMPTZ`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS auto BOOLEAN NOT NULL DEFAULT FALSE`
];

export async function migrate() {
  const sql = db();
  for (const stmt of SCHEMA) await sql.query(stmt);
}

// ---------- contacts & messages ----------
export async function upsertContact(channel, externalId, name) {
  const sql = db();
  const rows = await sql`
    INSERT INTO contacts (channel, external_id, name, last_inbound_at)
    VALUES (${channel}, ${externalId}, ${name || null}, now())
    ON CONFLICT (channel, external_id)
    DO UPDATE SET last_inbound_at = now(), name = COALESCE(contacts.name, EXCLUDED.name)
    RETURNING *`;
  return rows[0];
}

export async function getContact(id) {
  const rows = await db()`SELECT * FROM contacts WHERE id = ${id}`;
  return rows[0] || null;
}

export async function addMessage(contactId, role, text, latencyMs = null) {
  await db()`INSERT INTO messages (contact_id, role, text, latency_ms) VALUES (${contactId}, ${role}, ${text}, ${latencyMs})`;
}

export async function recentMessages(contactId, limit = 16) {
  const rows = await db()`SELECT role, text, created_at FROM messages WHERE contact_id = ${contactId} ORDER BY id DESC LIMIT ${limit}`;
  return rows.reverse();
}

export async function logEvent(contactId, kind, detail) {
  await db()`INSERT INTO events (contact_id, kind, detail) VALUES (${contactId}, ${kind}, ${detail})`;
}

// ---------- usage / budget ----------
export async function addUsage(inputTokens, outputTokens, usd) {
  await db()`
    INSERT INTO usage_daily (day, requests, input_tokens, output_tokens, usd)
    VALUES ((now() AT TIME ZONE 'Asia/Jakarta')::date, 1, ${inputTokens}, ${outputTokens}, ${usd})
    ON CONFLICT (day) DO UPDATE SET
      requests = usage_daily.requests + 1,
      input_tokens = usage_daily.input_tokens + EXCLUDED.input_tokens,
      output_tokens = usage_daily.output_tokens + EXCLUDED.output_tokens,
      usd = usage_daily.usd + EXCLUDED.usd`;
}

export async function usageToday() {
  const rows = await db()`SELECT * FROM usage_daily WHERE day = (now() AT TIME ZONE 'Asia/Jakarta')::date`;
  return rows[0] || { requests: 0, input_tokens: 0, output_tokens: 0, usd: 0 };
}
