// Runs every AdminPilot task once against Claude with the sample inputs and saves the real
// results for the free, read-only demo on the portfolio.
//
// Usage (PowerShell, from the project folder, with ANTHROPIC_API_KEY set):
//   node scripts/record-adminpilot.mjs            # all tasks
//   node scripts/record-adminpilot.mjs inbox      # one task

import { readFile, writeFile } from 'node:fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { TASKS, runTask } from '../api/_lib/adminpilot.js';

const SAMPLES = new URL('../assets/data/adminpilot-samples.json', import.meta.url);
const OUT = new URL('../assets/data/adminpilot-recorded.json', import.meta.url);

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY belum diset. Lihat petunjuk di halaman proyek.');
  process.exit(1);
}

const samples = JSON.parse(await readFile(SAMPLES, 'utf8'));
let recorded = {};
try { recorded = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }

const only = process.argv[2];
const tasks = only ? [only] : Object.keys(TASKS);
const client = new Anthropic();

for (const task of tasks) {
  if (!TASKS[task]) { console.error(`Tugas tidak dikenal: ${task}`); continue; }
  process.stdout.write(`- ${TASKS[task].label} ... `);
  try {
    const out = await runTask(client, task, samples[task]);
    if (!out.ok) { console.log(`gagal: ${out.error}`); continue; }
    recorded[task] = { ...out, recorded_at: new Date().toISOString() };
    console.log(`ok (${(out.ms / 1000).toFixed(1)} dtk, ${out.cost.input_tokens}+${out.cost.output_tokens} token, ~Rp${out.cost.idr})`);
  } catch (err) {
    console.log(`error: ${err?.status || ''} ${err?.message || err}`);
  }
}

await writeFile(OUT, JSON.stringify(recorded, null, 2) + '\n');
console.log(`\nDisimpan ke assets/data/adminpilot-recorded.json`);
