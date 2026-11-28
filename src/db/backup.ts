/** Sauvegarde à chaud cohérente de la base (VACUUM INTO). À planifier (cron / Planificateur de tâches). */
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { db } from './index.ts';

const dir = path.join(config.dataDir, 'backups');
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const file = path.join(dir, `socius-${stamp}.db`);
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
console.log(`Sauvegarde créée : ${file}`);

// Conserve les 30 dernières sauvegardes
const all = readdirSync(dir).filter((f) => /^socius-\d{8}-\d{6}\.db$/.test(f)).sort();
for (const old of all.slice(0, Math.max(0, all.length - 30))) unlinkSync(path.join(dir, old));
console.log('Rappel : la clé SECRET_KEY est nécessaire pour lire les données chiffrées ; sauvegardez-la séparément.');
