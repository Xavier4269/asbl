import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { config, smtpEnabled, stripeEnabled } from './config.ts';
import { run, scalar } from './db/index.ts';
import { csrfMiddleware, requireStaff, sessionMiddleware } from './lib/auth.ts';
import { sqlNow } from './lib/format.ts';
import { html } from './lib/html.ts';
import { processOutbox } from './lib/mailer.ts';
import { appPage, publicPage } from './views/layout.ts';
import { empty } from './views/ui.ts';
import { runReminders } from './jobs/reminders.ts';

import authRoutes from './routes/auth.ts';
import publicRoutes from './routes/public.ts';
import portalRoutes from './routes/portal.ts';
import webhookRoutes from './routes/webhooks.ts';
import dashboardRoutes from './routes/dashboard.ts';
import memberRoutes from './routes/members.ts';
import subscriptionRoutes from './routes/subscriptions.ts';
import financeRoutes from './routes/finance.ts';
import donationRoutes from './routes/donations.ts';
import invoiceRoutes from './routes/invoices.ts';
import eventRoutes from './routes/events.ts';
import stockRoutes from './routes/stock.ts';
import mailingRoutes from './routes/mailings.ts';
import reportRoutes from './routes/reports.ts';
import adminRoutes from './routes/admin.ts';
import documentRoutes from './routes/documents.ts';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy ? 1 : false);
app.set('query parser', 'simple');

// ---------------------------------------------------------------------------
// En-têtes de sécurité
// ---------------------------------------------------------------------------
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src-elem 'self'",
      "style-src-attr 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "form-action 'self' https://checkout.stripe.com",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "object-src 'none'",
      ...(config.secureCookies ? ['upgrade-insecure-requests'] : []),
    ].join('; '),
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (config.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  next();
});

app.use('/static', express.static(path.join(config.root, 'public'), { maxAge: config.isProd ? '7d' : 0, index: false, dotfiles: 'deny' }));
app.get('/robots.txt', (_req, res) => void res.type('text/plain').send('User-agent: *\nDisallow: /\nAllow: /adhesion\nAllow: /agenda\n'));
app.get('/sante', (_req, res) => void res.json({ ok: true, db: scalar('SELECT 1') === 1 }));

// Webhook Stripe : corps brut nécessaire pour vérifier la signature (avant tout autre parseur)
app.use('/webhooks', express.raw({ type: 'application/json', limit: '512kb' }), webhookRoutes);

app.use(express.urlencoded({ extended: false, limit: '300kb', parameterLimit: 3000 }));
app.use(sessionMiddleware);
app.use(csrfMiddleware);
app.use((req, res, next) => {
  // Les pages authentifiées ne doivent pas être mises en cache
  if (req.user) res.setHeader('Cache-Control', 'no-store');
  next();
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
app.use(authRoutes);
app.use(publicRoutes);
app.use('/espace', portalRoutes);

const staff = express.Router();
staff.use(requireStaff);
staff.use(dashboardRoutes);
staff.use('/adherents', memberRoutes);
staff.use(subscriptionRoutes);
staff.use(financeRoutes);
staff.use('/dons', donationRoutes);
staff.use('/factures', invoiceRoutes);
staff.use('/evenements', eventRoutes);
staff.use('/inventaire', stockRoutes);
staff.use('/emailings', mailingRoutes);
staff.use('/statistiques', reportRoutes);
staff.use(documentRoutes);
staff.use(adminRoutes);
app.use(staff);

// ---------------------------------------------------------------------------
// 404 & erreurs
// ---------------------------------------------------------------------------
app.use((req: Request, res: Response) => {
  res.status(404);
  const body = empty('Page introuvable', "La page demandée n'existe pas ou a été déplacée.", html`<a class="btn btn-secondary" href="/">Retour à l'accueil</a>`);
  res.send(req.user && req.user.role !== 'membre' && !req.mfaPending ? appPage(req, res, 'Introuvable', body) : publicPage(req, res, 'Introuvable', body));
});

app.use((err: Error & { status?: number; code?: string }, req: Request, res: Response, _next: NextFunction) => {
  const status = err.status ?? (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`, err);
  const message = status >= 500 ? 'Une erreur inattendue est survenue. Elle a été journalisée.' : err.message;
  res.status(status);
  if (res.headersSent) return;
  const body = empty(status === 403 ? 'Accès refusé' : status === 404 ? 'Introuvable' : 'Erreur', message, html`<a class="btn btn-secondary" href="/">Retour</a>`);
  res.send(req.user && req.user.role !== 'membre' && !req.mfaPending ? appPage(req, res, 'Erreur', body) : publicPage(req, res, 'Erreur', body));
});

// ---------------------------------------------------------------------------
// Tâches de fond
// ---------------------------------------------------------------------------
function housekeeping(): void {
  run('DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?', sqlNow(), sqlNow(-config.sessionIdleMinutes * 60_000));
  run('DELETE FROM user_tokens WHERE expires_at < ?', sqlNow(-7 * 86_400_000));
}

setInterval(() => void processOutbox(), 30_000).unref();
setInterval(housekeeping, 15 * 60_000).unref();
setInterval(() => runReminders(), 60 * 60_000).unref();
setTimeout(() => {
  housekeeping();
  runReminders();
  void processOutbox();
}, 3_000).unref();

app.listen(config.port, () => {
  console.log(`\n  Socius démarré : ${config.baseUrl}`);
  console.log(`  Environnement : ${config.isProd ? 'production' : 'développement'} · SMTP : ${smtpEnabled() ? 'actif' : 'désactivé (journal)'} · Stripe : ${stripeEnabled() ? 'actif' : 'désactivé'}`);
  if (!scalar('SELECT COUNT(*) FROM users')) console.log('  Aucun utilisateur : lancez `npm run create-admin` ou `npm run seed` (données de démonstration).');
  console.log('');
});
