import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const envFile = path.join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
const isProd = env.NODE_ENV === 'production';

const dataDir = path.resolve(root, env.DATA_DIR || './data');
mkdirSync(dataDir, { recursive: true });
mkdirSync(path.join(dataDir, 'documents'), { recursive: true });

function loadSecret(): Buffer {
  const fromEnv = (env.SECRET_KEY || '').trim();
  if (fromEnv) {
    if (!/^[0-9a-fA-F]{64}$/.test(fromEnv)) {
      throw new Error('SECRET_KEY doit contenir exactement 64 caractères hexadécimaux.');
    }
    return Buffer.from(fromEnv, 'hex');
  }
  if (isProd) {
    throw new Error('SECRET_KEY est obligatoire en production (voir .env.example).');
  }
  const file = path.join(dataDir, '.secret');
  if (!existsSync(file)) {
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
}

const port = Number(env.PORT || 3000);
const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

if (isProd && !baseUrl.startsWith('https://')) {
  throw new Error('En production, BASE_URL doit être en https://');
}

export const config = {
  root,
  isProd,
  port,
  baseUrl,
  baseOrigin: new URL(baseUrl).origin,
  secureCookies: baseUrl.startsWith('https://'),
  dataDir,
  dbFile: path.join(dataDir, 'socius.db'),
  documentsDir: path.join(dataDir, 'documents'),
  secretKey: loadSecret(),
  sessionIdleMinutes: Number(env.SESSION_IDLE_MINUTES || 30),
  sessionAbsoluteHours: 12,
  trustProxy: env.TRUST_PROXY === '1',
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    secure: env.SMTP_SECURE === '1',
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
  },
  mailFrom: env.MAIL_FROM || 'Socius <noreply@localhost>',
  stripe: {
    secretKey: env.STRIPE_SECRET_KEY || '',
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
  },
  maxUploadBytes: 10 * 1024 * 1024,
};

export const stripeEnabled = () => Boolean(config.stripe.secretKey);
export const smtpEnabled = () => Boolean(config.smtp.host);
