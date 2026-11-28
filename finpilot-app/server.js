import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';
import { SqliteStore } from './src/store.js';
const dir = path.dirname(fileURLToPath(import.meta.url));
let secret = process.env.FINPILOT_SECRET;
if (!secret || secret.length < 32) { secret = randomBytes(32).toString('hex'); console.warn('FINPILOT_SECRET is not set (32+ characters). Using a temporary secret; everyone is signed out on restart.'); }
let store, where;
if (process.env.DATABASE_URL) { const { PgStore } = await import('./src/store.pg.js'); store = new PgStore(process.env.DATABASE_URL); where = 'PostgreSQL'; }
else { const f = process.env.FINPILOT_DB || path.join(dir, 'data', 'finpilot.db'); mkdirSync(path.dirname(f), { recursive: true }); store = new SqliteStore(f); where = 'SQLite file ' + f; }
const port = Number(process.env.PORT) || 3000;
createApp({ store, secret, staticDir: path.join(dir, 'public') }).server().listen(port, () => console.log(`FinPilot running at http://localhost:${port} using ${where}`));
