// Yuk Main Bola business rules: weekly sessions, slot counts, Jakarta time helpers.
import { db } from './db.js';

export const PRICE = 35000;
export const CAPACITY = 15;
export const SESSIONS = [
  { key: 'rabu_malam', label: 'Rabu malam', day: 3, time: '19.00' },
  { key: 'jumat_malam', label: 'Jumat malam', day: 5, time: '20.00' },
  { key: 'sabtu_pagi', label: 'Sabtu pagi', day: 6, time: '07.00' },
  { key: 'minggu_sore', label: 'Minggu sore (sesi pemula)', day: 0, time: '16.00' }
];
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

// "Now" as a Date whose UTC fields read as Jakarta wall-clock time (UTC+7, no DST).
export function jakartaNow() { return new Date(Date.now() + 7 * 3600 * 1000); }
export function isoDate(d) { return d.toISOString().slice(0, 10); }
export function prettyDate(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  return `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function todayText() { return prettyDate(isoDate(jakartaNow())); }

// Regular members already registered for a session (simulated, stable per date) so the
// schedule looks like a running community. Real bookings from the bot are added on top.
function regulars(key, iso) {
  let h = 0;
  for (const ch of key + iso) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const base = { rabu_malam: 6, jumat_malam: 7, sabtu_pagi: 10, minggu_sore: 4 }[key] || 5;
  return Math.min(CAPACITY - 2, base + (h % 4));
}

// Upcoming sessions in the next 14 days (sessions starting in less than 2 hours are closed).
export function upcomingDates(days = 14) {
  const now = jakartaNow();
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i));
    for (const s of SESSIONS) {
      if (d.getUTCDay() !== s.day) continue;
      const [hh, mm] = s.time.split('.').map(Number);
      const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm);
      if (start - now.getTime() < 2 * 3600 * 1000) continue;
      out.push({ ...s, date: isoDate(d) });
    }
  }
  return out;
}

export async function scheduleWithSlots(days = 14) {
  const list = upcomingDates(days);
  if (!list.length) return [];
  const sql = db();
  const rows = await sql`
    SELECT session_key, session_date::text AS date, COALESCE(SUM(people), 0)::int AS booked
    FROM bookings WHERE status = 'terkonfirmasi' AND session_date >= ${list[0].date}
    GROUP BY session_key, session_date`;
  const booked = new Map(rows.map((r) => [r.session_key + r.date, r.booked]));
  return list.map((s) => {
    const taken = regulars(s.key, s.date) + (booked.get(s.key + s.date) || 0);
    return { key: s.key, label: s.label, time: s.time, date: s.date, tanggal: prettyDate(s.date), terisi: Math.min(CAPACITY, taken), sisa: Math.max(0, CAPACITY - taken), kapasitas: CAPACITY };
  });
}

export function bookingCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = 'YMB-';
  for (let i = 0; i < 5; i++) c += chars[Math.floor(Math.random() * chars.length)];
  return c;
}

// Public dashboard shows only "Andi R." style names.
export function maskName(name) {
  if (!name) return 'Pelanggan';
  const parts = String(name).trim().split(/\s+/);
  return parts[0].slice(0, 14) + (parts[1] ? ' ' + parts[1][0].toUpperCase() + '.' : '');
}
