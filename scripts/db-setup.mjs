// Creates the AdminPilot tables in Neon (safe to run more than once).
// Usage: node --env-file=.env.local scripts/db-setup.mjs
import { migrate } from '../api/_lib/db.js';

await migrate();
console.log('Tabel AdminPilot siap.');
