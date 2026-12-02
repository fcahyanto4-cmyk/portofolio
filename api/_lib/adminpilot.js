// AdminPilot: shared task definitions for the live API function and the recording script.
// Every task asks Claude for JSON that must match a Zod schema (structured outputs),
// so the page can render it without guessing.

import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';

export const MODEL = 'claude-opus-5-5';
// Claude Opus 5.5 list price, USD per token (input $4 / output $20 per 1M tokens).
const PRICE_IN = 4 / 1_000_000;
const PRICE_OUT = 20 / 1_000_000;
const USD_TO_IDR = 16_000; // rough conversion for display only

// ---------- shared brand context (kept stable so every task speaks the same voice) ----------
const SYSTEM = `Kamu adalah AdminPilot, asisten admin marketing untuk Yuk Main Bola, komunitas main bareng (mabar) minisoccer di Jakarta.

Fakta bisnis yang boleh kamu pakai:
- Biaya main Rp35.000 per orang per sesi. Pembayaran lewat QRIS atau transfer.
- Sesi rutin: Rabu malam 19.00, Jumat malam 20.00, Sabtu pagi 07.00, Minggu sore 16.00. Satu sesi 15 pemain.
- Pemain baru boleh datang sendiri; tim diacak di lapangan. Ada sesi khusus pemula setiap Minggu sore.
- Kanal: Instagram @yukmainbola, WhatsApp admin, dan form di website.

Gaya bahasa: bahasa Indonesia santai tapi sopan, sapa pelanggan dengan "Kak", singkat, ramah, satu ajakan yang jelas per pesan. Emoji secukupnya (maksimal dua).

Aturan:
1. Semua pesan yang kamu tulis adalah DRAF untuk disetujui admin manusia, bukan dikirim otomatis.
2. Jangan menjanjikan refund, diskon, kompensasi, atau perubahan harga. Jika pelanggan meminta hal itu, tandai perlu eskalasi dan tulis draf yang mengakui masalahnya tanpa berjanji.
3. Jangan mengarang fakta di luar daftar di atas. Jika informasi tidak ada, katakan admin akan mengecek.
4. Jangan menyalin nomor telepon, rekening, atau data pribadi ke dalam draf.
5. Isi semua field sesuai skema. Tulis dalam bahasa Indonesia.`;

// ---------- task: customer inbox triage + reply drafts ----------
const InboxSchema = z.object({
  ringkasan_inbox: z.string().describe('Satu-dua kalimat: kondisi inbox hari ini dan apa yang harus dikerjakan dulu.'),
  items: z.array(z.object({
    id: z.string(),
    kategori: z.enum(['pertanyaan_info', 'booking', 'keluhan', 'pembatalan', 'kerja_sama', 'spam', 'lainnya']),
    urgensi: z.enum(['tinggi', 'sedang', 'rendah']),
    sentimen: z.enum(['positif', 'netral', 'negatif']),
    ringkasan: z.string().describe('Inti pesan dalam satu kalimat.'),
    info_penting: z.array(z.string()).describe('Data yang perlu dicatat ke tracker: tanggal, sesi, jumlah orang, dll.'),
    perlu_eskalasi: z.boolean(),
    alasan_eskalasi: z.string().describe('Kosongkan ("") jika tidak perlu eskalasi.'),
    draf_balasan: z.string().describe('Draf balasan untuk disetujui admin. Kosongkan ("") untuk spam.'),
    tindak_lanjut: z.string().describe('Langkah admin berikutnya, termasuk kapan follow-up.'),
  })),
});

// ---------- task: follow-up planner ----------
const FollowupSchema = z.object({
  catatan: z.string().describe('Ringkasan rencana follow-up hari ini.'),
  prioritas: z.array(z.object({
    nama: z.string(),
    alasan: z.string().describe('Kenapa pelanggan ini dihubungi hari ini.'),
    jenis: z.enum(['H+1', 'H+3', 'H+7', 'H-1', 'reaktivasi', 'setelah_keluhan']),
    kanal: z.string(),
    waktu_kirim: z.string().describe('Jam kirim yang disarankan, contoh "10.00".'),
    pesan: z.string().describe('Draf pesan yang sudah dipersonalisasi.'),
  })),
  dilewati: z.array(z.object({
    nama: z.string(),
    alasan: z.string(),
  })).describe('Pelanggan yang sengaja tidak dihubungi hari ini dan alasannya.'),
});

// ---------- task: weekly content calendar ----------
const ContentSchema = z.object({
  tema_minggu: z.string(),
  posts: z.array(z.object({
    hari: z.enum(['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu']),
    kanal: z.enum(['Instagram', 'TikTok', 'WhatsApp Status', 'WhatsApp Grup']),
    format: z.enum(['feed', 'carousel', 'reels', 'story', 'status', 'broadcast']),
    judul: z.string(),
    caption: z.string(),
    hashtag: z.array(z.string()),
    cta: z.string(),
    ide_visual: z.string(),
  })),
  catatan_admin: z.string().describe('Hal yang perlu disiapkan admin: foto, data, persetujuan.'),
});

// ---------- task: weekly report from CSV ----------
const ReportSchema = z.object({
  judul: z.string(),
  ringkasan_eksekutif: z.string().describe('Tiga sampai empat kalimat untuk pembuka rapat.'),
  metrik: z.array(z.object({
    nama: z.string(),
    minggu_ini: z.string(),
    perubahan: z.string().describe('Dibanding minggu lalu, contoh "+2 (+22%)".'),
    status: z.enum(['naik_baik', 'turun_buruk', 'stabil', 'perlu_perhatian']),
    catatan: z.string(),
  })),
  insight: z.array(z.string()),
  rekomendasi: z.array(z.object({
    aksi: z.string(),
    pic: z.string().describe('Penanggung jawab, contoh "Admin" atau "Koordinator lapangan".'),
    target: z.string(),
  })),
  pertanyaan_rapat: z.array(z.string()),
});

export const TASKS = {
  inbox: {
    label: 'Inbox pelanggan',
    schema: InboxSchema,
    effort: 'low',
    limits: { maxItems: 12, maxChars: 6000 },
    prompt: (input) => `Berikut pesan pelanggan yang masuk hari ini (${input.tanggal || 'hari ini'}). Klasifikasikan setiap pesan, tentukan urgensi dan sentimen, catat info penting, tandai yang perlu eskalasi, dan tulis draf balasan.

${(input.pesan || []).map((m) => `[${m.id}] via ${m.kanal} dari ${m.dari}, ${m.waktu}:\n${m.teks}`).join('\n\n')}`,
  },
  followup: {
    label: 'Rencana follow-up',
    schema: FollowupSchema,
    effort: 'low',
    limits: { maxItems: 15, maxChars: 6000 },
    prompt: (input) => `Hari ini ${input.tanggal}. Aturan follow-up: H+1 setelah pesan pertama, H+3 jika belum membalas (kirim sisa slot), H+7 pesan terakhir lalu berhenti, H-1 pengingat sebelum jadwal main, reaktivasi untuk member yang 14 hari atau lebih tidak main, dan cek kepuasan setelah keluhan selesai. Maksimal 3 follow-up per calon pelanggan. Jangan hubungi orang yang minta berhenti dihubungi.

Pilih siapa yang dihubungi hari ini, urutkan dari yang paling penting, dan tulis pesannya. Jelaskan juga siapa yang dilewati.

Tracker pelanggan:
${(input.pelanggan || []).map((c) => `- ${c.nama} | tahap: ${c.tahap} | kanal: ${c.kanal} | kontak terakhir: ${c.kontak_terakhir} | follow-up sudah: ${c.followup}x | sesi favorit: ${c.sesi || '-'} | catatan: ${c.catatan}`).join('\n')}`,
  },
  content: {
    label: 'Kalender konten',
    schema: ContentSchema,
    effort: 'low',
    limits: { maxItems: 1, maxChars: 3000 },
    prompt: (input) => `Buat kalender konten untuk satu minggu (${input.minggu}).

Tujuan: ${input.tujuan}
Audiens: ${input.audiens}
Kanal yang dipakai: ${(input.kanal || []).join(', ')}
Promo/info minggu ini: ${input.promo}
Jumlah posting: ${input.jumlah_post || 6}

Setiap posting punya satu tujuan jelas. Caption siap pakai, hashtag 3-6 buah, dan ide visual yang bisa dibuat admin sendiri dengan HP atau Canva.`,
  },
  report: {
    label: 'Laporan mingguan',
    schema: ReportSchema,
    effort: 'medium',
    limits: { maxItems: 1, maxChars: 5000 },
    prompt: (input) => `Buat laporan mingguan untuk rapat tim Senin dari data berikut (CSV, satu baris per minggu, baris terakhir = minggu ini). Hitung perubahan dari data, jangan menebak angka yang tidak ada. Beri rekomendasi yang bisa langsung dikerjakan.

Konteks tambahan: ${input.konteks || '-'}

${input.csv}`,
  },
};

// ---------- validation of incoming live requests ----------
export function validateInput(task, input) {
  const def = TASKS[task];
  if (!def) return 'Tugas tidak dikenal.';
  if (!input || typeof input !== 'object') return 'Input kosong.';
  const raw = JSON.stringify(input);
  if (raw.length > def.limits.maxChars) return `Input terlalu panjang (maks. ${def.limits.maxChars} karakter).`;
  const list = input.pesan || input.pelanggan;
  if (Array.isArray(list) && list.length > def.limits.maxItems) return `Maksimal ${def.limits.maxItems} baris per permintaan.`;
  return null;
}

export function costOf(usage) {
  const inTok = (usage?.input_tokens || 0) + (usage?.cache_read_input_tokens || 0) + (usage?.cache_creation_input_tokens || 0);
  const outTok = usage?.output_tokens || 0;
  const usd = inTok * PRICE_IN + outTok * PRICE_OUT;
  return { input_tokens: inTok, output_tokens: outTok, usd: Number(usd.toFixed(5)), idr: Math.round(usd * USD_TO_IDR) };
}

// ---------- run one task against Claude ----------
export async function runTask(client, task, input) {
  const def = TASKS[task];
  const started = Date.now();
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    messages: [{ role: 'user', content: def.prompt(input) }],
    output_config: { effort: def.effort, format: betaZodOutputFormat(def.schema) },
    // If Claude declines on safety grounds, the API retries on a fallback model in the same call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  });
  const ms = Date.now() - started;

  if (response.stop_reason === 'refusal') {
    return { ok: false, error: 'Claude menolak permintaan ini. Coba ubah isi input.', ms };
  }
  if (response.stop_reason === 'max_tokens' || !response.parsed_output) {
    return { ok: false, error: 'Jawaban tidak lengkap. Coba kurangi jumlah input.', ms };
  }
  return {
    ok: true,
    task,
    model: response.model,
    result: response.parsed_output,
    cost: costOf(response.usage),
    ms,
  };
}
